# Sovereign AI — Command Center

A powerful AI command-center chat app built with Next.js. It ships with a free no-key AI backend (Pollinations) and supports any OpenAI-compatible provider (Groq, OpenRouter, Gemini, etc.) via Settings.

## Features
- Action-oriented AI command center for business, strategy, copy, code, and analysis
- Free default AI (no API key required)
- Plug in any OpenAI-compatible API key/model in Settings
- Streaming-style chat UI with markdown rendering
- Conversation history (local, browser storage)
- Quick command prompts
- Ready for Vercel deployment

## Run locally
```bash
npm install
npm run dev
```
Open http://localhost:3000

## Deploy
[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fprajwal185%2Fsovereign-ai-command-center&project-name=sovereign-ai-command-center&repository-name=sovereign-ai-command-center)

Or:
```bash
npm run build
npx vercel deploy --prod
```

## Configure a stronger free key (optional)
Open **Settings** in the app and switch provider to **Custom OpenAI-compatible API**.

Examples:
- **Groq**: base URL `https://api.groq.com/openai/v1`, model `llama-3.3-70b-versatile`, your Groq key
- **OpenRouter**: base URL `https://openrouter.ai/api/v1`, model `meta-llama/llama-3.3-70b-instruct:free`, your OpenRouter key
- **Gemini (OpenAI compat)**: base URL `https://generativelanguage.googleapis.com/v1beta/openai`, model `gemini-2.0-flash`, your Gemini key

## Notes
- The default free backend is rate-limited by the provider. For heavy use, add your own key in Settings.
- No secrets are stored in the repo.
