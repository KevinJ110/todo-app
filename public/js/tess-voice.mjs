export function matchTessWakePhrase(transcript) {
  const normalized = String(transcript || "")
    .normalize("NFKC")
    .trim()
    .replace(/[.!?,;:]+/g, " ")
    .replace(/\s+/g, " ");
  const match = normalized.match(/^(?:hey\s+)?tess(?:\s+|$)(.*)$/i);
  return match ? { detected: true, command: match[1].trim() } : { detected: false, command: "" };
}

export function createTessVoiceSession({
  windowRef = window,
  onCommand = () => {},
  onStatus = () => {},
} = {}) {
  const Recognition = windowRef.SpeechRecognition || windowRef.webkitSpeechRecognition;
  let recognition = null;
  let active = false;
  let paused = false;
  let retryTimer = null;
  let generation = 0;

  function report(message) {
    onStatus(message);
  }

  function clearRecognition() {
    const current = recognition;
    recognition = null;
    if (current) {
      current.onend = null;
      try {
        current.stop();
      } catch {}
    }
  }

  function startRecognition(currentGeneration) {
    if (!active || paused || windowRef.document?.hidden || currentGeneration !== generation || recognition || !Recognition) return;
    const instance = new Recognition();
    recognition = instance;
    instance.lang = windowRef.navigator.language || "en-US";
    instance.continuous = true;
    instance.interimResults = false;
    instance.maxAlternatives = 1;
    instance.onstart = () => report("Hands-free listening is active in this foreground tab. Say “TESS” or “Hey TESS” before your request.");
    instance.onspeechstart = () => windowRef.speechSynthesis?.cancel();
    instance.onresult = (event) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (!result.isFinal) continue;
        const match = matchTessWakePhrase(result[0]?.transcript);
        if (!match.detected) continue;
        if (!match.command) {
          report("I’m listening. Say your request after “TESS.”");
          continue;
        }
        report("Request heard. TESS is working on it.");
        onCommand(match.command);
      }
    };
    instance.onerror = (event) => {
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        active = false;
        report("Microphone permission was denied. You can still use push-to-talk or type to TESS.");
      } else if (event.error !== "no-speech" && event.error !== "aborted") {
        report("Hands-free listening stopped. Try again, use push-to-talk, or type your message.");
      }
    };
    instance.onend = () => {
      if (recognition === instance) recognition = null;
      if (active && !paused && !windowRef.document?.hidden && currentGeneration === generation) {
        retryTimer = windowRef.setTimeout(() => startRecognition(currentGeneration), 350);
      }
    };
    try {
      instance.start();
    } catch {
      if (recognition === instance) recognition = null;
      if (active && !paused && !windowRef.document?.hidden && currentGeneration === generation) {
        retryTimer = windowRef.setTimeout(() => startRecognition(currentGeneration), 700);
      }
    }
  }

  async function start({ requestPermission = true } = {}) {
    if (!Recognition) {
      report("Hands-free wake-word listening is not supported in this browser. Use push-to-talk or type instead.");
      return false;
    }
    if (!windowRef.isSecureContext) {
      report("Voice input requires a secure HTTPS connection (or localhost).");
      return false;
    }
    if (requestPermission) {
      if (!windowRef.navigator.mediaDevices?.getUserMedia) {
        report("Microphone access is unavailable here. Use push-to-talk or type instead.");
        return false;
      }
      let stream;
      try {
        stream = await windowRef.navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (error) {
        report(error?.name === "NotAllowedError" || error?.name === "SecurityError"
          ? "Microphone permission was denied. Allow access for this site, or use push-to-talk or type."
          : "Could not access a microphone. Use push-to-talk or type instead.");
        return false;
      } finally {
        stream?.getTracks().forEach((track) => track.stop());
      }
    }
    active = true;
    paused = false;
    generation += 1;
    startRecognition(generation);
    return true;
  }

  function pause() {
    if (!active) return;
    paused = true;
    windowRef.clearTimeout(retryTimer);
    clearRecognition();
    report("Hands-free listening is paused while TESS speaks or the page is not active.");
  }

  function resume() {
    if (!active) return;
    paused = false;
    if (!windowRef.document?.hidden) startRecognition(generation);
  }

  function stop() {
    active = false;
    paused = false;
    generation += 1;
    windowRef.clearTimeout(retryTimer);
    clearRecognition();
    report("Hands-free listening is off. Push-to-talk and typing are still available.");
  }

  function isActive() {
    return active;
  }

  function isSupported() {
    return Boolean(Recognition);
  }

  return { start, pause, resume, stop, isActive, isSupported };
}
