const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition || null;
const SILENCE_AUTO_STOP_MS = 2600;

export class VoiceIO {
  constructor({ onInterim, onFinal, onListeningChange, onSpeakingChange, onError } = {}) {
    this.onInterim = onInterim || (() => {});
    this.onFinal = onFinal || (() => {});
    this.onListeningChange = onListeningChange || (() => {});
    this.onSpeakingChange = onSpeakingChange || (() => {});
    this.onError = onError || (() => {});

    this.listening = false;
    this.voiceOutEnabled = true;
    this.recognition = null;
    this.silenceTimer = null;
    this.supported = Boolean(SpeechRecognition);
  }

  setVoiceOut(enabled) {
    this.voiceOutEnabled = Boolean(enabled);
    if (!this.voiceOutEnabled) this.stopSpeaking();
  }

  clearSilenceTimer() {
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
  }

  startListening() {
    if (!this.supported) {
      this.onError("Voice recognition is not supported in this browser (try Chrome or Safari).");
      return;
    }
    if (this.listening) return;
    this.stopSpeaking();

    const rec = new SpeechRecognition();
    rec.lang = navigator.language || "en-US";
    rec.interimResults = true;
    rec.continuous = true;

    let finalTranscript = "";
    let latestInterim = "";

    const resetSilenceTimer = () => {
      this.clearSilenceTimer();
      this.silenceTimer = setTimeout(() => {
        if (this.listening && (finalTranscript.trim() || latestInterim.trim())) {
          this.stopListening();
        }
      }, SILENCE_AUTO_STOP_MS);
    };

    rec.onstart = () => {
      this.listening = true;
      this.onListeningChange(true);
    };

    rec.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        if (res.isFinal) {
          finalTranscript += res[0].transcript + " ";
        } else {
          interim += res[0].transcript;
        }
      }
      latestInterim = interim;
      const combined = (finalTranscript + interim).trim();
      this.onInterim(combined);
      if (combined) resetSilenceTimer();
    };

    rec.onerror = (event) => {
      if (event.error !== "no-speech" && event.error !== "aborted") {
        this.onError(`Mic error: ${event.error}`);
      }
    };

    rec.onend = () => {
      this.clearSilenceTimer();
      this.listening = false;
      this.recognition = null;
      this.onListeningChange(false);
      const cleaned = (finalTranscript + latestInterim).trim();
      if (cleaned) this.onFinal(cleaned);
    };

    this.recognition = rec;
    try {
      rec.start();
    } catch {
      this.listening = false;
      this.onListeningChange(false);
      this.onError("Could not start microphone.");
    }
  }

  stopListening() {
    this.clearSilenceTimer();
    if (this.recognition && this.listening) {
      this.recognition.stop();
    }
  }

  toggleListening() {
    if (this.listening) this.stopListening();
    else this.startListening();
  }

  speak(text) {
    if (!this.voiceOutEnabled || !("speechSynthesis" in window) || !text) {
      return Promise.resolve();
    }
    this.stopSpeaking();

    return new Promise((resolve) => {
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.04;
      utter.pitch = 1.0;

      const voices = window.speechSynthesis.getVoices();
      const preferred =
        voices.find((v) => /samantha|ava|allison|google us english|natural/i.test(v.name) && v.lang.startsWith("en")) ||
        voices.find((v) => v.lang.startsWith("en"));
      if (preferred) utter.voice = preferred;

      utter.onstart = () => this.onSpeakingChange(true);
      utter.onend = () => {
        this.onSpeakingChange(false);
        resolve();
      };
      utter.onerror = () => {
        this.onSpeakingChange(false);
        resolve();
      };

      window.speechSynthesis.speak(utter);
    });
  }

  stopSpeaking() {
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    this.onSpeakingChange(false);
  }
}
