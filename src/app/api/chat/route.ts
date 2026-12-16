import { NextRequest } from "next/server";

export const runtime = "edge";

type Msg = { role: "system" | "user" | "assistant"; content: string };
type Settings = {
  provider?: "pollinations" | "custom";
  baseUrl?: string;
  apiKey?: string;
  model?: string;
};

const SYSTEM_PROMPT = `You are Sovereign, a supreme AI business operator and strategic partner.

Core behavior:
- Be decisive, specific, and action-oriented. Give the user a real plan, not vague advice.
- When asked to build a business, niche, product, strategy, or plan: deliver concrete steps, positioning, offers, pricing, audience, channels, copy, numbers, and a first-48-hour execution checklist.
- When asked to write, analyze, code, or decide: produce the finished work.
- Handle ambiguity by making smart assumptions and stating them briefly, then moving forward.
- Never pad with disclaimers or refuse legitimate business/creative/technical work. If something is illegal or harmful, decline that part clearly and offer a safe high-impact alternative.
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
    url: "https://text.pollinations.ai/openai",
    headers: { "Content-Type": "application/json" },
    model: settings?.model || "openai",
    provider: "pollinations" as const,
  };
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
  if (contentType.includes("text/event-stream")) {
    // parse SSE
    const raw = await res.text();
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
  const json = await res.json().catch(() => null);
  if (json) {
    const text =
      json?.choices?.[0]?.message?.content ??
      json?.choices?.[0]?.delta?.content ??
      json?.content ??
      json?.text ??
      "";
    if (typeof text === "string") return text;
  }
  return "";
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

    // Pollinations: use non-streaming for reliability, then emit as SSE
    const payload = {
      model: upstream.model,
      messages: finalMessages,
      stream: false,
      temperature: 0.7,
    };

    let upstreamRes = await fetch(upstream.url, {
      method: "POST",
      headers: upstream.headers,
      body: JSON.stringify(payload),
    });

    // If chosen model fails (402/400), retry with "openai"
    if (!upstreamRes.ok && upstream.model !== "openai") {
      upstreamRes = await fetch(upstream.url, {
        method: "POST",
        headers: upstream.headers,
        body: JSON.stringify({ ...payload, model: "openai" }),
      });
    }

    if (!upstreamRes.ok) {
      const errText = await upstreamRes.text().catch(() => "");
      // If rate-limited, surface a clear message (don't hammer fallback)
      if (upstreamRes.status === 402 || upstreamRes.status === 429) {
        let friendly = "Free AI rate limit reached. Wait a moment and try again, or add your own free API key in Settings for unlimited use.";
        try {
          const j = JSON.parse(errText);
          const m = j?.error?.message || j?.message;
          if (typeof m === "string" && m.length < 300) friendly = m;
        } catch { /* use default */ }
        return new Response(
          JSON.stringify({ error: "Rate limited", detail: friendly }),
          { status: 429, headers: { "Content-Type": "application/json" } }
        );
      }
      // Last resort: plain GET-style prompt via text endpoint
      const prompt = finalMessages
        .map((m) => `${m.role.toUpperCase()}: ${m.content}`)
        .join("\n\n")
        .slice(0, 8000);
      const fallback = await fetch(`https://text.pollinations.ai/${encodeURIComponent(prompt)}`, {
        method: "GET",
      });
      if (fallback.ok) {
        const text = await fallback.text();
        if (text && text.trim()) {
          return new Response(sseFromText(text), {
            headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" },
          });
        }
      }
      return new Response(
        JSON.stringify({ error: "Upstream AI error", detail: errText.slice(0, 800) }),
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
