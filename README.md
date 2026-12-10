# T-1 — Agent Harness as Operating System

[![T-1 Demo (click for full video)](demo.gif)](demo.mp4)

> **Watch full real-time video:** [demo.mp4](demo.mp4) — *"I want to play piano"* → live synth widget, *"check the weather in Texas"* → live multi-city weather deck, hand-drawn clock sketch → live Braun-style analog clock.

A minimal, zero-dependency local prototype demonstrating a single thesis: **a sufficiently capable agent harness is indistinguishable from an operating system.**

No apps. No file browsers. No desktop chrome. Just a shared multimodal surface—voice, ink, text, and dropped files in; ephemeral interactive tools, diagrams, media, local compute, and invisible persistent memory out.

## Quickstart (Node >= 20, zero `npm install`)

```bash
git clone https://github.com/3ackson/tablet-agent.git
cd tablet-agent
cp .env.example .env   # add your GEMINI_API_KEY (stays 100% local)
npm start
```

Open **http://localhost:3030**.

> No API key yet? `npm start` still works immediately in local Demo Mode (try the starter cues to materialize a live focus timer, a playable micro synth, or invisible local memory). You can also paste a Gemini API key later in **Setup (`•••`)**—it stays strictly on your machine.

## Things to try

- **Ephemeral UI (no apps):** *"Build me a Pomodoro timer"*, *"Make a playable synth"*, *"Give me a live mortgage calculator"*.
- **Sketch-to-Reality:** Draw a rough UI wireframe directly on the matte surface with your mouse, trackpad, or stylus and pause (or say *"make this real"*).
- **Spatial annotation:** Circle a card or draw an arrow between two artifacts and ask T-1 to combine or modify them.
- **Invisible storage (no Finder):** *"Remember my packing list: passport, charger, film camera"* -> reload the page -> *"What's on my packing list?"* (persisted in `.t1-workspace/memory.json`).
- **Drop anything onto the tablet:** Drag an image, CSV, JSON, or text file straight onto the screen and ask T-1 to analyze, chart, or transform it.
- **Real-time voice:** Click the orange mic button (or hold **Spacebar**) to talk directly with Gemini Live native audio.
