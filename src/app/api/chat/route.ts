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
  - [[NEXT]] followed by the exact next step to execute, OR
  - [[GOAL_COMPLETE]] when the goal is fully achieved with all deliverables provided.
- Format for clarity: short headings, bullets, tables when useful. Keep momentum.`;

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

// Classic free endpoint exposes one anonymous model: openai-fast. The old
// "openai" alias can resolve to a stale invalid model, so use only canonical.
const FREE_MODELS = ["openai-fast"];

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
    // Only known-good free aliases are tried; a bogus saved model
    // (e.g. "openai/gpt-6-luna:classic") would 400 and surface as an error.
    // (The custom-provider path returns earlier, so this is always Pollinations.)
    const modelsToTry = FREE_MODELS;
    let lastErrText = "";
    let lastStatus = 0;
    let upstreamRes: Response | null = null;

    for (const model of modelsToTry) {
      // Pollinations classic free endpoint: keep payload minimal. Collapse the
      // conversation into a single user prompt; multi-message requests with a
      // long first message can hit a stale upstream model-alias error. Add a
      // small nonce so we don't hit upstream's cached bad response for the same
      // payload shape.
      const prompt = finalMessages
        .map((m) => `${m.role.toUpperCase()}: ${m.content}`)
        .join("\n\n") + `\n\n[request:${Date.now().toString(36)}]`;
      const payload = {
        model,
        messages: [{ role: "user", content: prompt }],
        stream: false,
      };
      try {
        const res = await fetch(upstream.url, {
          method: "POST",
          headers: upstream.headers,
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          upstreamRes = res;
          break;
        }
        lastStatus = res.status;
        lastErrText = await res.text().catch(() => "");
        // For rate limit/auth/payment/model-not-found errors, try next model; for 5xx also try next.
        if (![400, 401, 402, 403, 404, 429, 500, 502, 503, 504].includes(res.status)) {
          break;
        }
      } catch (e: unknown) {
        lastErrText = e instanceof Error ? e.message : String(e);
        lastStatus = 0;
      }
    }

    if (!upstreamRes || !upstreamRes.ok) {
      // Last resort: plain GET prompt endpoint (works even when POST model
      // resolution is flaky on the classic API).
      const prompt = finalMessages
        .map((m) => `${m.role.toUpperCase()}: ${m.content}`)
        .join("\n\n")
        .slice(0, 6000) + `\n\n[request:${Date.now().toString(36)}]`;
      try {
        const fallback = await fetch(`https://text.pollinations.ai/${encodeURIComponent(prompt)}`);
        if (fallback.ok) {
          const text = (await fallback.text()).trim();
          const looksLikeErrorJson = text.startsWith("{") && /"error"|"status"\s*:\s*(4|5)\d\d/i.test(text);
          if (text && !looksLikeErrorJson) {
            return new Response(sseFromText(text), {
              headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" },
            });
          }
        }
      } catch { /* ignore */ }

      if (lastStatus === 402 || lastStatus === 429) {
        let friendly = "Free AI is busy/rate-limited right now. Wait a moment and retry, or add your own free API key in Settings for uninterrupted power.";
        try {
          const j = JSON.parse(lastErrText);
          const m = j?.error?.message || j?.message;
          if (typeof m === "string" && m.length < 300) friendly = m;
        } catch { /* use default */ }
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

    const text = await extractTextFromResponse(upstreamRes);
    if (!text) {
      return new Response(
        JSON.stringify({ error: "Empty response from AI provider" }),
        { status: 502, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(sseFromText(text), {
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

