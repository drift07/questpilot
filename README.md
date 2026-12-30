# QuestPilot Local — Ultra-Low-CPU 100% Playthrough AI Companion

Run a real-time 100% completionist gaming companion locally on your PC using **Qwen**, **Kimi**, **NVIDIA Nemotron**, **Ollama / LM Studio**, **OpenRouter**, or **Gemini Free Tier**—engineered to keep CPU usage near zero while gaming.

## Why It Stays Ultra-Low CPU While Gaming
- **48×27 Pixel-Diff Gating (<0.2 ms)**: Skips JPEG encoding and API calls completely whenever your screen is static (menus, pause, cutscenes).
- **2 FPS OS Compositor Capture**: Requests only 2 FPS at 960×540 max from `getDisplayMedia` instead of 60 FPS video capture.
- **No Heavy Local Audio/Video Loops**: Eliminates 60 Hz `requestAnimationFrame` mic meters and uses hardware-accelerated OS `SpeechRecognition` / `SpeechSynthesis` with instant barge-in.
- **Zero Video Transcoding**: YouTube walkthroughs fetch chapter timestamps via lightweight HTTP; local videos extract 4–10 sparse 640px keyframes via hardware `<video>` seek.

## Quick Local Setup
```bash
npm install
cp .env.example .env
# Add ONE key in .env (QWEN_API_KEY, KIMI_API_KEY, NVIDIA_API_KEY, OPENROUTER_API_KEY, or leave empty for Ollama)
npm run dev
```
Open `http://localhost:5173`. You can also switch providers and paste keys directly in **API & CPU Settings** inside the UI.

## Supported Providers
| Provider | Default Base URL | Recommended Vision Model | Env Key |
| :--- | :--- | :--- | :--- |
| **Qwen (Model Studio)** | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | `qwen-vl-max-latest` | `QWEN_API_KEY` / `DASHSCOPE_API_KEY` |
| **Kimi (Moonshot AI)** | `https://api.moonshot.ai/v1` | `kimi-k3.1-pro` | `KIMI_API_KEY` / `MOONSHOT_API_KEY` |
| **NVIDIA Nemotron (NIM)** | `https://integrate.api.nvidia.com/v1` | `nvidia/nemotron-3.5-super-vl-120b-a12b` | `NVIDIA_API_KEY` |
| **Ollama / LM Studio** | `http://127.0.0.1:11434/v1` | `qwen2.5vl:7b` | *(none required)* |
| **OpenRouter** | `https://openrouter.ai/api/v1` | `qwen/qwen2.5-vl-72b-instruct:free` | `OPENROUTER_API_KEY` |
| **Google Gemini Free** | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-helium` | `GEMINI_API_KEY` |
