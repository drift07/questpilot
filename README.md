# QuestPilot Local — Ultra-Low-CPU 100% Playthrough AI Companion

Run a real-time 100% completionist gaming companion locally on your PC using **Qwen**, **Kimi**, **NVIDIA Nemotron**, **Ollama / LM Studio**, **OpenRouter**, or **Gemini Free Tier**—engineered to keep CPU usage near zero while gaming.

## Why It Stays Ultra-Low CPU While Gaming
- **48×27 Pixel-Diff Gating (<0.2 ms)**: Skips JPEG encoding and API calls whenever your screen is static (menus, pause).
- **Adaptive Backoff**: Checks slow from 8s to 14s to 20s while nothing happens and return to 8s when the scene changes. Tune it with **Diff Sensitivity** and **Ignore HUD Edges** in Settings.
- **2 FPS OS Compositor Capture**: Requests only 2 FPS at 960×540 from `getDisplayMedia` instead of 60 FPS video capture.
- **No Heavy Local Audio/Video Loops**: No `requestAnimationFrame` loops. Voice uses the OS `SpeechRecognition` / `SpeechSynthesis`, speaks each sentence as it streams in, and stops the moment you talk.
- **Zero Video Transcoding**: YouTube walkthroughs use chapters, or timed captions when there are none, over plain HTTP. Local videos extract 4–10 sparse 640px keyframes via hardware `<video>` seek.

## Voice
Pick a **Voice Engine** in Settings:
- **OS Instant Voice (default, free, ~0% CPU)**: the best choice while playing. Microsoft Edge has the softest voices (Ava, Emma).
- **Free Neural Voice (Kokoro, Apache-2.0)**: runs on your PC in a Web Worker with no key or cloud service. The first use downloads about 92 MB. It keeps one CPU core busy while preparing speech, so with a demanding game running, expect a few seconds before it starts and pauses between phrases. It runs on the CPU only: on WebGPU the model returned corrupt audio on an RX 9060 XT.
- **ElevenLabs (optional, paid)**: needs your own key and a paid plan, and receives the text of each spoken reply.

**Speak to interrupt** (off by default) uses Silero VAD on your PC to stop the voice when you talk. The microphone is open only while the co-pilot is speaking. Wear headphones, or it may hear itself.

## Mini-HUD for a Single Monitor
**Pop Out Mini-HUD** opens a small always-on-top window (Chrome or Edge) with the next missable warning, two objectives, progress and Push-to-Talk. Run the game in borderless-windowed mode. A web page cannot read keys while the game has focus, so while playing either use **Simultaneous** mic mode or hold the button in the Mini-HUD.

## Privacy and Security
- The API and the web page listen on `127.0.0.1` only, and the API rejects requests from any other website.
- Keys pasted in Settings stay in memory until you press **Save Key to Local .env**, which stores them as plain text in the git-ignored `.env` file.

## Quick Local Setup
```bash
npm install
cp .env.example .env
# Add ONE key in .env (QWEN_API_KEY, KIMI_API_KEY, NVIDIA_API_KEY, OPENROUTER_API_KEY, or leave empty for Ollama)
npm run dev
```
Open `http://localhost:5173`. Check changes with `npm run lint`, `npm run build` and `npm test`. You can also switch providers and paste keys directly in **API & CPU Settings** inside the UI.

## 100% Free Stack ($0/month)
**API & CPU** opens with one-click free setups:
- **Google Gemini Free Tier**: the quickest start. Needs a free key; Google may use what you send.
- **Local Ollama**: offline and private, no key. Install it from https://ollama.com/download, then run `ollama pull qwen2.5vl:3b` (3.2 GB) or `ollama pull qwen2.5vl:7b` (6 GB). QuestPilot lists the models you have. They share your graphics card with the game. For walkthrough indexing, raise Ollama's context length to at least 16k.
- **OpenRouter `:free`**: about 50 requests a day, so use the Manual Scan Only profile.
- **NVIDIA NIM**: free trial access with a limit on requests per minute.

The OS voice, Kokoro and Silero are free too.

## Supported Providers
If `gemini-flash-latest` is overloaded or out of free requests, QuestPilot answers with `gemini-3.5-flash-lite` for 10 minutes, then tries it again.

| Provider | Default Base URL | Recommended Vision Model | Env Key |
| :--- | :--- | :--- | :--- |
| **Qwen (Model Studio)** | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | `qwen3.8-flash` | `QWEN_API_KEY` / `DASHSCOPE_API_KEY` |
| **Kimi (Moonshot AI)** | `https://api.moonshot.ai/v1` | `kimi-k3.1-pro` | `KIMI_API_KEY` / `MOONSHOT_API_KEY` |
| **NVIDIA Nemotron (NIM)** | `https://integrate.api.nvidia.com/v1` | `nvidia/nemotron-3.5-super-vl-120b-a12b` | `NVIDIA_API_KEY` |
| **Ollama / LM Studio** | `http://127.0.0.1:11434/v1` | `qwen2.5vl:3b` | *(none required)* |
| **OpenRouter** | `https://openrouter.ai/api/v1` | `nvidia/nemotron-3.5-super-vl:free` | `OPENROUTER_API_KEY` |
| **Google Gemini Free** | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-flash-latest` (app default) | `GEMINI_API_KEY` |
