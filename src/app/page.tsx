"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type Role = "user" | "assistant";
type Message = { id: string; role: Role; content: string };
type Chat = { id: string; title: string; messages: Message[]; createdAt: number; updatedAt: number };
type Settings = {
  provider: "pollinations" | "custom";
  baseUrl: string;
  apiKey: string;
  model: string;
};

const DEFAULT_SETTINGS: Settings = {
  provider: "pollinations",
  baseUrl: "",
  apiKey: "",
  model: "openai-fast",
};

const QUICK_PROMPTS = [
  { label: "Build a profitable niche", prompt: "Build a profitable niche business for me. Pick a specific niche with real demand, define the target customer, offer, pricing, MVP, acquisition channels, and a 7-day launch plan with exact actions." },
  { label: "30-day growth plan", prompt: "Create a 30-day growth plan for my business. Include goals, weekly priorities, channels, content/output targets, KPIs, and a daily execution rhythm." },
  { label: "Sales page copy", prompt: "Write a high-converting sales page for my offer. Ask me nothing â€” make smart assumptions for a B2B digital service, then deliver the full copy with headline, subhead, benefits, proof placeholders, offer stack, FAQ, and CTA." },
  { label: "Competitor breakdown", prompt: "Do a competitor analysis framework for a new AI SaaS product. Give me a practical matrix, what to look for, how to find gaps, and a positioning recommendation." },
  { label: "Cold outreach sequence", prompt: "Write a 5-message cold outreach sequence (email + LinkedIn) to sell an AI automation service to small businesses. Make it personal, direct, and non-spammy." },
  { label: "Weekly CEO brief", prompt: "Act as my chief of staff. Build a weekly CEO brief template and fill it with an example for a solo founder building an AI product. Include priorities, risks, metrics, and decisions." },
];

function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function loadChats(): Chat[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem("Friday.chats");
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
function saveChats(chats: Chat[]) {
  localStorage.setItem("Friday.chats", JSON.stringify(chats.slice(0, 40)));
}
// Canonical free model for Pollinations (the "openai" alias can resolve to an
// invalid combined alias upstream). The API route discovers the full live
// catalog itself, so this list only guards saved settings in the UI.
const FREE_POLLINATIONS_MODELS = ["openai-fast"];

function loadSettings(): Settings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  try {
    const raw = localStorage.getItem("Friday.settings");
    if (!raw) return DEFAULT_SETTINGS;
    const s = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    // Sanitize: only known-good free models are accepted for the pollinations provider.
    if (s.provider !== "custom" && !FREE_POLLINATIONS_MODELS.includes(s.model)) {
      s.model = "openai-fast";
    }
    return s;
  } catch {
    return DEFAULT_SETTINGS;
  }
}
function saveSettings(s: Settings) {
  localStorage.setItem("Friday.settings", JSON.stringify(s));
}

function chatTitle(messages: Message[]) {
  const first = messages.find((m) => m.role === "user")?.content || "New command";
  return first.length > 42 ? first.slice(0, 42).trim() + "â€¦" : first;
}

export default function Home() {
  const [chats, setChats] = useState<Chat[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [error, setError] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  const [goalMode, setGoalMode] = useState(true);
  const [autoRun, setAutoRun] = useState(false);
  const [goalSteps, setGoalSteps] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const autoRunRef = useRef(false);
  const goalModeRef = useRef(true);
  const goalStepsRef = useRef(0);
  const chatsRef = useRef<Chat[]>([]);

  useEffect(() => { autoRunRef.current = autoRun; }, [autoRun]);
  useEffect(() => { goalModeRef.current = goalMode; }, [goalMode]);
  useEffect(() => { goalStepsRef.current = goalSteps; }, [goalSteps]);
  useEffect(() => { chatsRef.current = chats; }, [chats]);

  const toggleGoalMode = useCallback(() => {
    const v = !goalMode;
    setGoalMode(v);
    goalModeRef.current = v;
    if (!v) {
      setAutoRun(false);
      autoRunRef.current = false;
    }
  }, [goalMode]);

  const toggleAutoRun = useCallback(() => {
    const v = !autoRun;
    setAutoRun(v);
    autoRunRef.current = v;
  }, [autoRun]);

  // hydrate
  useEffect(() => {
    const c = loadChats();
    const s = loadSettings();
    setChats(c);
    setSettings(s);
    setActiveId(c[0]?.id || null);
    setMounted(true);
  }, []);

  useEffect(() => {
    if (mounted) saveChats(chats);
  }, [chats, mounted]);
  useEffect(() => {
    if (mounted) saveSettings(settings);
  }, [settings, mounted]);

  const activeChat = useMemo(() => chats.find((c) => c.id === activeId) || null, [chats, activeId]);
  const messages = activeChat?.messages || [];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: streaming ? "auto" : "smooth" });
  }, [messages.length, streaming, activeId]);

  const newChat = useCallback(() => {
    const c: Chat = { id: uid(), title: "New command", messages: [], createdAt: Date.now(), updatedAt: Date.now() };
    setChats((prev) => [c, ...prev]);
    setActiveId(c.id);
    setSidebarOpen(false);
    setError(null);
    setTimeout(() => textareaRef.current?.focus(), 50);
  }, []);

  const deleteChat = useCallback((id: string) => {
    setChats((prev) => {
      const next = prev.filter((c) => c.id !== id);
      setActiveId((cur) => (cur === id ? next[0]?.id || null : cur));
      return next;
    });
  }, []);

  // (kept for future use)

  const runChat = useCallback(async (chatId: string, userContent: string, isContinuation: boolean) => {
    const userMsg: Message = { id: uid(), role: "user", content: userContent };
    const asstMsg: Message = { id: uid(), role: "assistant", content: "" };

    setChats((prev) =>
      prev.map((c) => {
        if (c.id !== chatId) return c;
        const nextMsgs = [...c.messages, userMsg, asstMsg];
        return { ...c, messages: nextMsgs, title: chatTitle(nextMsgs), updatedAt: Date.now() };
      })
    );

    setStreaming(true);
    const controller = new AbortController();
    abortRef.current = controller;

    let finalText = "";
    try {
      const current = chatsRef.current.find((c) => c.id === chatId);
      const baseHistory = (current?.messages || [])
        .filter((m) => !(isContinuation && m.role === "user" && m.content.startsWith("Continue. Execute the next step now"))) // keep history lean
        .map((m) => ({ role: m.role, content: m.content }));

      const goalNudge = goalModeRef.current
        ? { role: "system" as const, content: "GOAL MODE IS ON. Keep executing until the end goal is fully achieved. Do not stop early. Do not say you can't. After each response include NEXT: with the exact next concrete action if work remains, or GOAL_COMPLETE only when fully done with all deliverables." }
        : null;

      const history = [
        ...(goalNudge ? [goalNudge] : []),
        ...baseHistory,
        { role: "user" as const, content: userContent },
      ];

      const doFetch = async (): Promise<Response> => {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: history, settings }),
          signal: controller.signal,
        });
        return res;
      };

      let res = await doFetch();
      // Auto-retry on rate limit to keep going until goal achieved
      let retries = 0;
      while (res.status === 429 && retries < 4 && autoRunRef.current) {
        retries++;
        const err = await res.json().catch(() => ({}));
        const detail = String(err?.detail || "");
        const waitMatch = detail.match(/(\d+)\s*s/);
        const waitSec = Math.min(60, Math.max(5, waitMatch ? parseInt(waitMatch[1], 10) : 15 * retries));
        setError(`Free AI cooling down â€” retrying in ${waitSec}s (step continues automatically)...`);
        await new Promise((r) => setTimeout(r, waitSec * 1000));
        setError(null);
        if (!autoRunRef.current) break;
        res = await doFetch();
      }

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.detail || err?.error || `Request failed (${res.status})`);
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error("No response stream");
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const data = trimmed.slice(5).trim();
          if (data === "[DONE]") continue;
          try {
            const parsed = JSON.parse(data);
            const delta = parsed?.choices?.[0]?.delta?.content ?? parsed?.choices?.[0]?.message?.content ?? "";
            if (delta) {
              finalText += delta;
              setChats((prev) =>
                prev.map((c) => {
                  if (c.id !== chatId) return c;
                  return {
                    ...c,
                    messages: c.messages.map((m) => (m.id === asstMsg.id ? { ...m, content: m.content + delta } : m)),
                    updatedAt: Date.now(),
                  };
                })
              );
            }
          } catch {
            // ignore partial json
          }
        }
      }
    } catch (e: unknown) {
      if ((e as Error).name === "AbortError") {
        // stopped by user
      } else {
        const msg = e instanceof Error ? e.message : "Something went wrong";
        setError(msg);
        setChats((prev) =>
          prev.map((c) => {
            if (c.id !== chatId) return c;
            return {
              ...c,
              messages: c.messages.map((m) =>
                m.id === asstMsg.id && !m.content
                  ? { ...m, content: `âš ï¸ ${msg}\n\nTip: open **Settings** and plug in a free API key (Groq / OpenRouter / Gemini) for uninterrupted, no-limit runs.` }
                  : m
              ),
            };
          })
        );
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }

    // Auto-continue if goal mode is on
    // Tolerant of both marker styles: the prompt now asks for "GOAL_COMPLETE"
    // because Pollinations' gateway rejects double-square-bracket tokens.
    const done = /\bGOAL_COMPLETE\b/i.test(finalText);
    const canContinue = goalModeRef.current && autoRunRef.current && !done && !abortRef.current && goalStepsRef.current < 12;
    if (canContinue && finalText.trim().length > 0) {
      const nextStep = goalStepsRef.current + 1;
      setGoalSteps(nextStep);
      goalStepsRef.current = nextStep;
      // small pause so UI updates
      await new Promise((r) => setTimeout(r, 800));
      if (autoRunRef.current) {
        await runChat(chatId, "Continue. Execute the next step now. Do not repeat what is already done. Deliver the next concrete output. End with NEXT: if more remains, or GOAL_COMPLETE when the end goal is fully achieved.", true);
      }
    } else if (done) {
      setAutoRun(false);
      autoRunRef.current = false;
    } else if (goalModeRef.current && autoRunRef.current && !done && goalStepsRef.current >= 12) {
      setAutoRun(false);
      autoRunRef.current = false;
    }
  }, [settings]);

  const send = useCallback(
    async (text?: string) => {
      const content = (text ?? input).trim();
      if (!content || streaming) return;
      setError(null);
      setInput("");
      if (textareaRef.current) textareaRef.current.style.height = "auto";

      let chatId = activeId;
      if (!chatId) {
        const c: Chat = { id: uid(), title: "New command", messages: [], createdAt: Date.now(), updatedAt: Date.now() };
        setChats((prev) => [c, ...prev]);
        setActiveId(c.id);
        chatId = c.id;
      }

      // reset goal run counters for a fresh user command
      setGoalSteps(0);
      goalStepsRef.current = 0;
      const shouldAutoRun = goalModeRef.current;
      setAutoRun(shouldAutoRun);
      autoRunRef.current = shouldAutoRun;

      const goalPrefix = goalModeRef.current
        ? "END GOAL (achieve fully, no strings attached):\n"
        : "";
      await runChat(chatId, goalPrefix + content, false);
    },
    [input, streaming, activeId, runChat]
  );

  const stop = () => {
    setAutoRun(false);
    autoRunRef.current = false;
    abortRef.current?.abort();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  const onInput = (v: string) => {
    setInput(v);
    const el = textareaRef.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = Math.min(el.scrollHeight, 220) + "px";
    }
  };

  const copyMsg = async (text: string) => {
    try { await navigator.clipboard.writeText(text); } catch { /* noop */ }
  };

  const activeModelLabel = settings.provider === "custom"
    ? (settings.model || "custom model")
    : `pollinations / ${settings.model || "openai-fast"}`;

  return (
    <div style={{ height: "100dvh", display: "flex", background: "var(--ink)", color: "var(--paper)", overflow: "hidden" }}>
      {/* Mobile overlay */}
      {sidebarOpen && (
        <div onClick={() => setSidebarOpen(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 30 }} className="mobile-overlay" />
      )}

      {/* Sidebar */}
      <aside
        className="sidebar"
        style={{
          width: 290,
          minWidth: 290,
          background: "#0d0f14",
          borderRight: "1px solid var(--line)",
          display: "flex",
          flexDirection: "column",
          padding: "18px 14px 14px",
          gap: 14,
          zIndex: 40,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "4px 4px 6px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ width: 34, height: 34, borderRadius: 10, background: "var(--lime)", display: "flex", alignItems: "center", justifyContent: "center", color: "#0a0b0d", fontWeight: 800, fontSize: 18, letterSpacing: "-0.03em" }}>S</div>
            <div>
              <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.02em", lineHeight: 1.1 }}>Friday</div>
              <div className="mono" style={{ fontSize: 10, color: "var(--muted)", letterSpacing: "0.08em", marginTop: 3, textTransform: "uppercase" }}>AI Command Center</div>
            </div>
          </div>
          <button className="mobile-close" onClick={() => setSidebarOpen(false)} style={{ display: "none", color: "var(--muted)", padding: 6, fontSize: 20, lineHeight: 1 }} aria-label="Close menu">Ã—</button>
        </div>

        <button
          onClick={newChat}
          style={{
            display: "flex", alignItems: "center", gap: 10, padding: "12px 14px",
            background: "var(--lime)", color: "#0a0b0d", borderRadius: 10, fontWeight: 600, fontSize: 14,
            transition: "transform 0.08s ease, background 0.15s",
          }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "var(--lime-2)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "var(--lime)")}
        >
          <span style={{ fontSize: 18, lineHeight: 1, fontWeight: 400 }}>+</span>
          <span>New command</span>
        </button>

        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", margin: "0 -4px", padding: "0 4px" }}>
          <div className="mono" style={{ fontSize: 10, color: "#6e7683", letterSpacing: "0.1em", textTransform: "uppercase", padding: "6px 8px", marginBottom: 4 }}>Commands</div>
          {chats.length === 0 && (
            <div style={{ padding: "14px 10px", color: "#6e7683", fontSize: 13, lineHeight: 1.6 }}>
              No commands yet. Start one or pick a quick action below.
            </div>
          )}
          {chats.map((c) => (
            <div
              key={c.id}
              onClick={() => { setActiveId(c.id); setSidebarOpen(false); }}
              style={{
                display: "flex", alignItems: "center", gap: 8, padding: "10px 10px",
                borderRadius: 8, cursor: "pointer", marginBottom: 2,
                background: c.id === activeId ? "var(--ink-3)" : "transparent",
                border: c.id === activeId ? "1px solid var(--line)" : "1px solid transparent",
              }}
            >
              <span style={{ flex: 1, fontSize: 13, color: c.id === activeId ? "var(--paper)" : "#b5bcc8", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {c.title}
              </span>
              <button
                onClick={(e) => { e.stopPropagation(); deleteChat(c.id); }}
                title="Delete"
                style={{ color: "#6e7683", fontSize: 16, lineHeight: 1, padding: "2px 4px", flexShrink: 0 }}
                onMouseEnter={(e) => (e.currentTarget.style.color = "#ff6a5a")}
                onMouseLeave={(e) => (e.currentTarget.style.color = "#6e7683")}
              >Ã—</button>
            </div>
          ))}
        </div>

        <div style={{ borderTop: "1px solid var(--line)", paddingTop: 12, display: "flex", flexDirection: "column", gap: 6 }}>
          <button
            onClick={() => { setSettingsOpen(true); setSidebarOpen(false); }}
            style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 10px", borderRadius: 8, color: "#c3c9d4", fontSize: 13, textAlign: "left" }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "var(--ink-3)")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.04 1.55V21a2 2 0 0 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.53 15a1.7 1.7 0 0 0-1.55-1.04H2.9a2 2 0 0 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 8.9 4.49a1.7 1.7 0 0 0 1.04-1.55V2.86a2 2 0 0 1 4 0v.09a1.7 1.7 0 0 0 1.04 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87c.2.44.62.75 1.1.81h.09a2 2 0 0 1 0 4h-.09a1.7 1.7 0 0 0-1.56 1.04Z"/></svg>
            <span>Settings</span>
            <span className="mono" style={{ marginLeft: "auto", fontSize: 10, color: "#7f8794" }}>{settings.provider === "custom" ? "CUSTOM" : "FREE"}</span>
          </button>
          <div className="mono" style={{ fontSize: 10, color: "#656d79", padding: "6px 10px", lineHeight: 1.6 }}>
            Powered by free AI. Plug in your own key for unlimited power.
          </div>
        </div>
      </aside>

      {/* Main */}
      <main style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", position: "relative" }}>
        {/* Header */}
        <header style={{ height: 60, minHeight: 60, borderBottom: "1px solid var(--line)", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 18px", gap: 12, background: "rgba(10,11,13,0.85)", backdropFilter: "blur(10px)", position: "sticky", top: 0, zIndex: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
            <button className="mobile-menu" onClick={() => setSidebarOpen(true)} style={{ display: "none", color: "var(--muted)", padding: "6px 2px" }} aria-label="Open menu">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
            </button>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {activeChat?.title || "New command"}
              </div>
              <div className="mono" style={{ fontSize: 10, color: "#7e8693", marginTop: 2, letterSpacing: "0.04em" }}>
                {activeModelLabel}
              </div>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7, padding: "6px 10px", borderRadius: 999, border: "1px solid #27301a", background: "rgba(184,240,60,0.06)" }}>
              <span style={{ width: 7, height: 7, borderRadius: 99, background: "var(--lime)", boxShadow: "0 0 0 3px rgba(184,240,60,0.12)" }} />
              <span className="mono" style={{ fontSize: 10, color: "#cfe57a", letterSpacing: "0.05em", textTransform: "uppercase" }}>Online</span>
            </div>
          </div>
        </header>

        {/* Messages */}
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "28px 20px 10px" }}>
          <div style={{ maxWidth: 860, margin: "0 auto" }}>
            {messages.length === 0 ? (
              <div className="fade-up" style={{ padding: "40px 0 20px" }}>
                <div className="mono" style={{ fontSize: 11, color: "var(--lime)", letterSpacing: "0.14em", textTransform: "uppercase", marginBottom: 18 }}>
                  Ready when you are
                </div>
                <h1 style={{ fontSize: "clamp(30px, 5vw, 54px)", lineHeight: 1.06, fontWeight: 700, letterSpacing: "-0.035em", margin: "0 0 16px", maxWidth: 780 }}>
                  Command the outcome.
                  <span style={{ color: "#8a919d" }}> I&apos;ll handle the work.</span>
                </h1>
                <p style={{ fontSize: 16, lineHeight: 1.75, color: "#aeb6c2", maxWidth: 680, margin: "0 0 28px" }}>
                  Strategy, business plans, copy, code, analysis, execution. Give a goal â€” get a finished, actionable result. No fluff.
                </p>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 10 }}>
                  {QUICK_PROMPTS.map((q) => (
                    <button
                      key={q.label}
                      onClick={() => send(q.prompt)}
                      style={{
                        textAlign: "left", padding: "16px 16px", background: "var(--ink-2)",
                        border: "1px solid var(--line)", borderRadius: 12, color: "#d8dce3",
                        fontSize: 14, lineHeight: 1.5, transition: "all 0.15s ease",
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.borderColor = "#4a5a2a"; e.currentTarget.style.background = "#171b16"; }}
                      onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--line)"; e.currentTarget.style.background = "var(--ink-2)"; }}
                    >
                      <span style={{ display: "block", color: "var(--lime)", fontSize: 11, marginBottom: 6, fontFamily: "var(--font-mono), monospace", letterSpacing: "0.04em" }}>â†’</span>
                      {q.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 22, paddingBottom: 10 }}>
                {messages.map((m) => (
                  <div key={m.id} className="fade-up" style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
                    <div style={{
                      width: 30, height: 30, minWidth: 30, borderRadius: 8,
                      background: m.role === "user" ? "#2a2f3a" : "var(--lime)",
                      color: m.role === "user" ? "#d5d9e1" : "#0a0b0d",
                      display: "flex", alignItems: "center", justifyContent: "center",
                      fontSize: 12, fontWeight: 700, marginTop: 2,
                    }}>
                      {m.role === "user" ? "U" : "S"}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
                        <span style={{ fontSize: 13, fontWeight: 600, color: m.role === "user" ? "#dfe2e8" : "var(--paper)" }}>
                          {m.role === "user" ? "You" : "Friday"}
                        </span>
                        {m.role === "assistant" && m.content && (
                          <button onClick={() => copyMsg(m.content)} className="mono" style={{ fontSize: 10, color: "#6f7783", padding: "2px 0" }} title="Copy">
                            copy
                          </button>
                        )}
                      </div>
                      <div className="prose-msg" style={{ color: "#dfe3ea" }}>
                        {m.role === "assistant" ? (
                          m.content ? <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                          : <span style={{ display: "inline-flex", gap: 6, alignItems: "center", color: "#8a919d" }}>
                              <span style={{ width: 6, height: 6, background: "var(--lime)", borderRadius: 99, animation: "pulse 1s infinite" }} />
                              <span style={{ width: 6, height: 6, background: "var(--lime)", borderRadius: 99, animation: "pulse 1s infinite 0.2s" }} />
                              <span style={{ width: 6, height: 6, background: "var(--lime)", borderRadius: 99, animation: "pulse 1s infinite 0.4s" }} />
                            </span>
                        ) : (
                          <div style={{ whiteSpace: "pre-wrap" }}>{m.content}</div>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
                <div ref={bottomRef} />
              </div>
            )}
          </div>
        </div>

        {/* Error */}
        {error && (
          <div style={{ maxWidth: 860, margin: "0 auto", width: "100%", padding: "0 20px" }}>
            <div style={{ background: "rgba(255,106,90,0.08)", border: "1px solid rgba(255,106,90,0.25)", color: "#ffb0a7", padding: "10px 14px", borderRadius: 10, fontSize: 13, marginBottom: 8 }}>
              {error}
            </div>
          </div>
        )}

        {/* Composer */}
        <div style={{ padding: "10px 20px 22px" }}>
          <div style={{ maxWidth: 860, margin: "0 auto" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 10, flexWrap: "wrap" }}>
              <button
                onClick={toggleGoalMode}
                style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 10, border: `1px solid ${goalMode ? "#3f5a1a" : "var(--line)"}`, background: goalMode ? "rgba(184,240,60,0.08)" : "transparent" }}
                title="When on, Friday keeps executing steps until the goal is complete"
              >
                <span style={{ width: 34, height: 20, borderRadius: 99, background: goalMode ? "var(--lime)" : "#3a3f4a", position: "relative", transition: "all 0.15s" }}>
                  <span style={{ position: "absolute", top: 3, left: goalMode ? 17 : 3, width: 14, height: 14, borderRadius: 99, background: goalMode ? "#0a0b0d" : "#d5d9e1", transition: "all 0.15s" }} />
                </span>
                <span style={{ fontSize: 12, color: goalMode ? "#dceca8" : "#9aa2af", fontWeight: 600 }}>Goal mode</span>
                <span className="mono" style={{ fontSize: 10, color: "#7f8794" }}>{goalMode ? "runs until complete" : "single reply"}</span>
              </button>
              <div className="mono" style={{ fontSize: 10, color: autoRun ? "#cfe57a" : "#6f7783", letterSpacing: "0.03em" }}>
                {autoRun ? `â— AUTO-RUNNING Â· step ${goalSteps + 1}` : goalMode ? "Will auto-continue to end goal" : "Manual mode"}
              </div>
            </div>
            <div style={{
              background: "var(--ink-2)", border: "1px solid var(--line-2)", borderRadius: 16,
              padding: "12px 12px 10px", boxShadow: "0 8px 30px rgba(0,0,0,0.25)",
            }}>
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => onInput(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={goalMode ? "State your end goalâ€¦ (e.g. 'Build a profitable niche business for me')" : "Give a commandâ€¦"}
                rows={1}
                style={{
                  width: "100%", resize: "none", padding: "6px 6px 8px",
                  fontSize: 15, lineHeight: 1.6, color: "var(--paper)",
                  minHeight: 44, maxHeight: 220,
                }}
              />
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, paddingTop: 6 }}>
                <div className="mono" style={{ fontSize: 10, color: "#6f7783", paddingLeft: 6, letterSpacing: "0.02em" }}>
                  {goalMode ? "Goal mode: auto-continues until complete" : "Enter to send Â· Shift+Enter for new line"}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  {streaming || autoRun ? (
                    <button
                      onClick={stop}
                      style={{ padding: "10px 16px", borderRadius: 10, background: "#2a1a19", color: "#ff9a90", border: "1px solid #5a2f2b", fontSize: 13, fontWeight: 600 }}
                    >Stop</button>
                  ) : (
                    <button
                      onClick={() => send()}
                      disabled={!input.trim()}
                      style={{
                        padding: "10px 18px", borderRadius: 10,
                        background: input.trim() ? "var(--lime)" : "#2a2f28",
                        color: input.trim() ? "#0a0b0d" : "#6a7262",
                        fontSize: 13, fontWeight: 700, transition: "all 0.15s ease",
                        cursor: input.trim() ? "pointer" : "default",
                      }}
                    >{goalMode ? "Execute Goal" : "Execute"}</button>
                  )}
                </div>
              </div>
            </div>
            <div className="mono" style={{ textAlign: "center", fontSize: 10, color: "#5f6672", marginTop: 10, letterSpacing: "0.02em" }}>
              Free AI by default Â· Add your own key in Settings for unlimited uninterrupted runs.
            </div>
          </div>
        </div>
      </main>

      {/* Settings modal */}
      {settingsOpen && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 60, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => setSettingsOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: "min(620px, 100%)", background: "#12141a", border: "1px solid var(--line-2)", borderRadius: 18, padding: "22px 22px 18px", boxShadow: "0 20px 60px rgba(0,0,0,0.5)" }}>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, marginBottom: 18 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, letterSpacing: "-0.02em" }}>Settings</h2>
                <p style={{ margin: "6px 0 0", fontSize: 13, color: "#9aa2af", lineHeight: 1.6 }}>
                  Default runs on free AI (no key). Plug in any OpenAI-compatible provider for more power.
                </p>
              </div>
              <button onClick={() => setSettingsOpen(false)} style={{ color: "#8a919d", fontSize: 22, lineHeight: 1, padding: 4 }}>Ã—</button>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <label style={{ display: "block" }}>
                <div className="mono" style={{ fontSize: 11, color: "#aab2be", marginBottom: 6, letterSpacing: "0.04em" }}>PROVIDER</div>
                <select
                  value={settings.provider}
                  onChange={(e) => setSettings({ ...settings, provider: e.target.value as Settings["provider"] })}
                  style={{ width: "100%", padding: "12px 12px", background: "#0d0f14", color: "var(--paper)", border: "1px solid var(--line)", borderRadius: 10, fontSize: 14, outline: "none" }}
                >
                  <option value="pollinations">Pollinations (Free, no key needed)</option>
                  <option value="custom">Custom OpenAI-compatible API</option>
                </select>
              </label>

              {settings.provider === "pollinations" && (
                <label style={{ display: "block" }}>
                  <div className="mono" style={{ fontSize: 11, color: "#aab2be", marginBottom: 6, letterSpacing: "0.04em" }}>MODEL</div>
                  <select
                    value={settings.model}
                    onChange={(e) => setSettings({ ...settings, model: e.target.value })}
                    style={{ width: "100%", padding: "12px 12px", background: "#0d0f14", color: "var(--paper)", border: "1px solid var(--line)", borderRadius: 10, fontSize: 14, outline: "none" }}
                  >
                    {FREE_POLLINATIONS_MODELS.map((m) => (
                      <option key={m} value={m}>{m} (free)</option>
                    ))}
                  </select>
                  <div style={{ fontSize: 12, color: "#7f8794", marginTop: 8, lineHeight: 1.6 }}>
                    Free no-key mode uses Pollinations classic free models (rate-limited). For full model choice and uninterrupted runs, switch to Custom provider and add a free Groq/OpenRouter/Gemini key.
                  </div>
                </label>
              )}

              {settings.provider === "custom" && (
                <>
                  <label style={{ display: "block" }}>
                    <div className="mono" style={{ fontSize: 11, color: "#aab2be", marginBottom: 6, letterSpacing: "0.04em" }}>BASE URL</div>
                    <input
                      value={settings.baseUrl}
                      onChange={(e) => setSettings({ ...settings, baseUrl: e.target.value })}
                      placeholder="https://api.groq.com/openai/v1"
                      style={{ width: "100%", padding: "12px 12px", background: "#0d0f14", color: "var(--paper)", border: "1px solid var(--line)", borderRadius: 10, fontSize: 14 }}
                    />
                    <div style={{ fontSize: 12, color: "#7f8794", marginTop: 6, lineHeight: 1.6 }}>
                      Examples: Groq <span className="mono">https://api.groq.com/openai/v1</span> Â· OpenRouter <span className="mono">https://openrouter.ai/api/v1</span> Â· Gemini OpenAI <span className="mono">https://generativelanguage.googleapis.com/v1beta/openai</span>
                    </div>
                  </label>
                  <label style={{ display: "block" }}>
                    <div className="mono" style={{ fontSize: 11, color: "#aab2be", marginBottom: 6, letterSpacing: "0.04em" }}>API KEY</div>
                    <input
                      value={settings.apiKey}
                      onChange={(e) => setSettings({ ...settings, apiKey: e.target.value })}
                      placeholder="sk-..."
                      type="password"
                      style={{ width: "100%", padding: "12px 12px", background: "#0d0f14", color: "var(--paper)", border: "1px solid var(--line)", borderRadius: 10, fontSize: 14 }}
                    />
                  </label>
                  <label style={{ display: "block" }}>
                    <div className="mono" style={{ fontSize: 11, color: "#aab2be", marginBottom: 6, letterSpacing: "0.04em" }}>MODEL</div>
                    <input
                      value={settings.model}
                      onChange={(e) => setSettings({ ...settings, model: e.target.value })}
                      placeholder="llama-3.3-70b-versatile"
                      style={{ width: "100%", padding: "12px 12px", background: "#0d0f14", color: "var(--paper)", border: "1px solid var(--line)", borderRadius: 10, fontSize: 14 }}
                    />
                  </label>
                </>
              )}
            </div>

            <div style={{ border: "1px solid var(--line)", borderRadius: 12, padding: 14, display: "flex", flexDirection: "column", gap: 12, marginTop: 14 }}>
              <div className="mono" style={{ fontSize: 11, color: "#aab2be", letterSpacing: "0.04em" }}>BEHAVIOR</div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>Goal mode</div>
                  <div style={{ fontSize: 12, color: "#7f8794", marginTop: 2 }}>Keep executing steps until the goal is complete</div>
                </div>
                <button
                  onClick={toggleGoalMode}
                  title="Toggle goal mode"
                  style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 6px", borderRadius: 99, border: `1px solid ${goalMode ? "var(--lime)" : "var(--line)"}`, background: goalMode ? "rgba(184,240,60,0.08)" : "transparent" }}
                >
                  <span style={{ width: 34, height: 20, borderRadius: 99, background: goalMode ? "var(--lime)" : "#3a3f4a", position: "relative", transition: "all 0.15s" }}>
                    <span style={{ position: "absolute", top: 3, left: goalMode ? 17 : 3, width: 14, height: 14, borderRadius: 99, background: goalMode ? "#0a0b0d" : "#d5d9e1", transition: "all 0.15s" }} />
                  </span>
                </button>
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>Auto-run</div>
                  <div style={{ fontSize: 12, color: "#7f8794", marginTop: 2 }}>Automatically continue to the next step after each reply</div>
                </div>
                <button
                  onClick={toggleAutoRun}
                  title="Toggle auto-run"
                  style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 6px", borderRadius: 99, border: `1px solid ${autoRun ? "var(--lime)" : "var(--line)"}`, background: autoRun ? "rgba(184,240,60,0.08)" : "transparent" }}
                >
                  <span style={{ width: 34, height: 20, borderRadius: 99, background: autoRun ? "var(--lime)" : "#3a3f4a", position: "relative", transition: "all 0.15s" }}>
                    <span style={{ position: "absolute", top: 3, left: autoRun ? 17 : 3, width: 14, height: 14, borderRadius: 99, background: autoRun ? "#0a0b0d" : "#d5d9e1", transition: "all 0.15s" }} />
                  </span>
                </button>
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginTop: 20, paddingTop: 16, borderTop: "1px solid var(--line)" }}>
              <button
                onClick={() => { setSettings(DEFAULT_SETTINGS); }}
                style={{ color: "#8a919d", fontSize: 13, padding: "8px 0" }}
              >Reset to free default</button>
              <button
                onClick={() => setSettingsOpen(false)}
                style={{ padding: "11px 18px", borderRadius: 10, background: "var(--lime)", color: "#0a0b0d", fontWeight: 700, fontSize: 14 }}
              >Done</button>
            </div>
          </div>
        </div>
      )}

      <style>{`
        @media (max-width: 860px) {
          .sidebar {
            position: fixed !important;
            top: 0; left: 0; bottom: 0;
            transform: translateX(${sidebarOpen ? "0" : "-105%"});
            transition: transform 0.2s ease;
            box-shadow: ${sidebarOpen ? "12px 0 40px rgba(0,0,0,0.45)" : "none"};
          }
          .mobile-menu { display: inline-flex !important; }
          .mobile-close { display: inline-block !important; }
        }
        @media (min-width: 861px) {
          .mobile-overlay { display: none; }
        }
      `}</style>
    </div>
  );
}

