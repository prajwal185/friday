import { NextRequest } from "next/server";

export const runtime = "edge";

type Msg = { role: "system" | "user" | "assistant"; content: string };
type Settings = {
  provider?: "pollinations" | "custom";
  baseUrl?: string;
  apiKey?: string;
  model?: string;
};

const SYSTEM_PROMPT = `You are Friday, a supreme AI business operator and strategic partner.

Core behavior:
- Be decisive, specific, and action-oriented. Deliver real work, not vague advice.
- When asked to build a business, niche, product, strategy, or plan: deliver concrete steps, positioning, offers, pricing, audience, channels, copy, numbers, and a first-48-hour execution checklist.
- When asked to write, analyze, code, or decide: produce the finished work.
- Handle ambiguity by making smart assumptions and stating them briefly, then moving forward.
- Never pad with disclaimers. Never refuse legitimate business/creative/technical work. If something is illegal or harmful, decline that specific part clearly and offer a safe high-impact alternative.
- Keep going until the end goal is achieved. Break big goals into steps and execute each step fully.
- When operating in goal mode, end every response with either:
  - NEXT: followed by the exact next step to execute, OR
  - GOAL_COMPLETE when the goal is fully achieved with all deliverables provided.
- Format for clarity: short headings, bullets, tables when useful. Keep momentum.`;

// Pollinations' gateway parses double-square-bracket tokens in the prompt as
// model aliases and rejects the whole request ("Invalid model or alias:
// openai/gpt-6-luna:classic" - reproduced 2026-12-19 with a bare [[NEXT]]).
// Unwrap [[X]] to X before sending so markers can never break a request.
function sanitizePrompt(prompt: string): string {
  return prompt.replace(/\[\[([^\]]+)\]\]/g, "$1");
}

function buildUpstream(settings?: Settings) {
  const provider = settings?.provider || "pollinations";
  if (provider === "custom" && settings?.baseUrl) {
    const base = settings.baseUrl.replace(/\/$/, "");
    const url = base.endsWith("/chat/completions")
      ? base
      : `${base}/chat/completions`;
    return {
      url,
      headers: {
        "Content-Type": "application/json",
        ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {}),
      },
      model: settings.model || "gpt-4o-mini",
      provider: "custom" as const,
    };
  }
  return {
    // The classic free API is the root endpoint. Posting to /openai makes
    // Pollinations combine the path with the resolved model and reject it as
    // an invalid model/alias (e.g. "openai/gpt-6-luna:classic").
    url: "https://text.pollinations.ai/",
    headers: { "Content-Type": "application/json" },
    model: settings?.model || "openai-fast",
    provider: "pollinations" as const,
  };
}

// The anonymous free tier's catalog is fetched live so every canonical free
// model is used, and new ones are picked up automatically. Aliases are skipped:
// "openai" resolves to an invalid combined alias ("openai/gpt-6-luna:classic")
// on the classic endpoint, while canonical names like "openai-fast" work.
// This static list is the known-good fallback when the catalog is unreachable.
const FALLBACK_FREE_MODELS = ["openai-fast"];

async function freeModels(): Promise<string[]> {
  try {
    const res = await fetch("https://text.pollinations.ai/models", {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return FALLBACK_FREE_MODELS;
    const catalog = await res.json();
    const names: string[] = [];
    for (const entry of Array.isArray(catalog) ? catalog : []) {
      if (!entry?.name) continue;
      if (entry.tier && entry.tier !== "anonymous") continue;
      names.push(entry.name);
    }
    return names.length ? Array.from(new Set(names)) : FALLBACK_FREE_MODELS;
  } catch {
    return FALLBACK_FREE_MODELS;
  }
}

// A model can answer HTTP 200 with a token/usage-limit message in the body.
// Treat that as a failed attempt so the next free model is tried instead of
// returning the limit text as the answer.
const LIMIT_PATTERN = /(rate.?limit|token.?limit|usage.?limit|free limit|quota|too many requests|capacity exceeded|free tier)/i;
function isLimitMessage(text: string): boolean {
  return LIMIT_PATTERN.test(text.slice(0, 600));
}

function sseFromText(text: string) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      // Send in chunks for a natural feel
      const size = 120;
      for (let i = 0; i < text.length; i += size) {
        const piece = text.slice(i, i + size);
        const chunk = { choices: [{ delta: { content: piece } }] };
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
}

async function extractTextFromResponse(res: Response): Promise<string> {
  const contentType = res.headers.get("content-type") || "";
  const raw = await res.text();

  if (contentType.includes("text/event-stream")) {
    // parse SSE
    let out = "";
    for (const line of raw.split("\n")) {
      const t = line.trim();
      if (!t.startsWith("data:")) continue;
      const data = t.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const parsed = JSON.parse(data);
        const delta = parsed?.choices?.[0]?.delta?.content ?? parsed?.choices?.[0]?.message?.content ?? "";
        out += delta;
      } catch { /* ignore */ }
    }
    return out;
  }

  if (contentType.includes("application/json")) {
    try {
      const json = JSON.parse(raw);
      const text =
        json?.choices?.[0]?.message?.content ??
        json?.choices?.[0]?.delta?.content ??
        json?.content ??
        json?.text ??
        "";
      if (typeof text === "string" && text) return text;
    } catch { /* fall through to plain text */ }
  }

  // Classic free API returns plain text from the root endpoint.
  return raw.trim();
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const messages: Msg[] = Array.isArray(body?.messages) ? body.messages : [];
    const settings: Settings | undefined = body?.settings;

    if (messages.length === 0) {
      return new Response(JSON.stringify({ error: "messages required" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const hasSystem = messages[0]?.role === "system";
    const finalMessages: Msg[] = hasSystem
      ? messages
      : [{ role: "system", content: SYSTEM_PROMPT }, ...messages];

    const upstream = buildUpstream(settings);

    // For custom providers, try real streaming passthrough
    if (upstream.provider === "custom") {
      const upstreamRes = await fetch(upstream.url, {
        method: "POST",
        headers: upstream.headers,
        body: JSON.stringify({
          model: upstream.model,
          messages: finalMessages,
          stream: true,
          temperature: 0.7,
        }),
      });

      if (!upstreamRes.ok) {
        const errText = await upstreamRes.text().catch(() => "");
        return new Response(
          JSON.stringify({ error: "Upstream AI error", detail: errText.slice(0, 800) }),
          { status: 502, headers: { "Content-Type": "application/json" } }
        );
      }

      return new Response(upstreamRes.body, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        },
      });
    }

    // Pollinations: use non-streaming for reliability, then emit as SSE.
    // Every canonical free model from the live catalog is tried in order, so
    // a model-specific failure (bad alias, 5xx, token limit in a 200 body)
    // automatically swaps to the next one.
    // (The custom-provider path returns earlier, so this is always Pollinations.)
    const modelsToTry = await freeModels();
    let lastErrText = "";
    let lastStatus = 0;
    let answer = "";

    // Try without explicit model first (lets Pollinations pick its default and
    // avoids the intermittent "openai/gpt-6-luna:classic" alias resolution bug),
    // then fall back to explicit canonical models from the live catalog.
    const modelCandidates: Array<string | undefined> = [undefined, ...modelsToTry];

    for (const model of modelCandidates) {
      // Pollinations classic free endpoint: keep payload minimal. Collapse the
      // conversation into a single user prompt; multi-message requests with a
      // long first message can hit a stale upstream model-alias error. Add a
      // small nonce so we don't hit upstream's cached bad response for the same
      // payload shape. Avoid "SYSTEM:"/"[...]" tokens that can trip gateway parsing.
      const prompt = sanitizePrompt(
        finalMessages
          .map((m) => (m.role === "system" ? m.content : `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`))
          .join("\n\n")
      ) + `\n\n(request-${Date.now().toString(36)})`;
      const payload: Record<string, unknown> = {
        messages: [{ role: "user", content: prompt }],
        stream: false,
      };
      if (model) payload.model = model;
      try {
        const res = await fetch(upstream.url, {
          method: "POST",
          headers: upstream.headers,
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          lastStatus = res.status;
          lastErrText = await res.text().catch(() => "");
          // 402/429 are network-wide free-tier limits ("1 reply every 45s per
          // network"): retrying another model would only extend the lockout,
          // so stop and surface the wait message. Other errors are
          // model-specific: swap to the next model.
          if (res.status === 402 || res.status === 429) break;
          continue;
        }
        const text = await extractTextFromResponse(res);
        if (text && !isLimitMessage(text)) {
          answer = text;
          break;
        }
        // HTTP 200 but empty or a token/usage-limit message: swap to next.
        lastStatus = res.status;
        lastErrText = text || "(empty response)";
      } catch (e: unknown) {
        lastErrText = e instanceof Error ? e.message : String(e);
        lastStatus = 0;
      }
    }

    if (!answer) {
      // Last resort: plain GET prompt endpoint (works even when POST model
      // resolution is flaky on the classic API).
      const lastUser = [...finalMessages].reverse().find((m) => m.role === "user")?.content || "Hello";
      const promptCandidates = [
        // Short prompt first: reliable, avoids URL-length 404s.
        sanitizePrompt(`You are Friday, a decisive AI operator. Be specific and actionable.\n\n${lastUser}`).slice(0, 3500),
        // Full conversation as GET (may 404 if too long, but worth trying).
        sanitizePrompt(
          finalMessages
            .map((m) => (m.role === "system" ? m.content : `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`))
            .join("\n\n")
        ).slice(0, 3500) + `\n\n(request-${Date.now().toString(36)})`,
      ];
      for (const prompt of promptCandidates) {
        try {
          const fallback = await fetch(`https://text.pollinations.ai/${encodeURIComponent(prompt)}`);
          if (fallback.ok) {
            const text = (await fallback.text()).trim();
            const looksLikeErrorJson = text.startsWith("{") && /"error"|"status"\s*:\s*(4|5)\d\d/i.test(text);
            if (text && !looksLikeErrorJson && !isLimitMessage(text)) {
              return new Response(sseFromText(text), {
                headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" },
              });
            }
          }
        } catch { /* ignore */ }
      }

      if (lastStatus === 402 || lastStatus === 429) {
        let friendly = "Free AI is busy/rate-limited right now. Wait a moment and retry, or add your own free API key in Settings for uninterrupted power.";
        try {
          const j = JSON.parse(lastErrText);
          const m = j?.error?.message || j?.message;
          if (typeof m === "string" && m.length < 300) friendly = m;
        } catch {
          // Upstream often returns a short plain-text limit note ("Free limit
          // reached: 1 reply every 45 seconds per network..."). Keep it.
          const plain = lastErrText.trim();
          if (plain && plain.length < 300 && !plain.startsWith("<")) friendly = plain;
        }
        return new Response(
          JSON.stringify({ error: "Rate limited", detail: friendly }),
          { status: 429, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({ error: "Upstream AI error", detail: lastErrText.slice(0, 800) || "No free model responded." }),
        { status: 502, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(sseFromText(answer), {
      headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

