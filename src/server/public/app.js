const textForm = document.querySelector("#text-form");
const textInput = document.querySelector("#text-input");
const sendButton = document.querySelector("#send-button");
const recordButton = document.querySelector("#record-button");
const recordLabel = document.querySelector("#record-label");
const recordHint = document.querySelector("#record-hint");
const recordVisual = document.querySelector("#record-visual");
const timer = document.querySelector("#timer");
const serverStatus = document.querySelector("#server-status");
const resultPlaceholder = document.querySelector("#result-placeholder");
const resultContent = document.querySelector("#result-content");
const resultError = document.querySelector("#result-error");

const replyAudio = document.querySelector("#reply-audio");
const playReply = document.querySelector("#play-reply");
const speechStatus = document.querySelector("#speech-status");
const speechAuto = document.querySelector("#speech-auto");
let speechReplyId = null;
let speechVersion = 0;
let speechAbort = null;
let speechURL = null;
let speechReady = false;

function clearSpeech() {
  speechVersion++;
  speechAbort?.abort();
  speechAbort = null;
  replyAudio.pause();
  replyAudio.removeAttribute("src");
  replyAudio.load();
  replyAudio.hidden = true;
  if (speechURL) URL.revokeObjectURL(speechURL);
  speechURL = null;
  speechReplyId = null;
  speechReady = false;
  playReply.disabled = true;
  playReply.textContent = "Play reply";
  speechStatus.textContent = "Spoken replies use an AI-generated voice.";
}

async function playSpeech() {
  const version = speechVersion;
  try {
    replyAudio.defaultPlaybackRate = 1.15;
    replyAudio.playbackRate = 1.15;
    replyAudio.preservesPitch = true;
    await replyAudio.play();
  } catch {
    if (version !== speechVersion) return;
    playReply.textContent = "Play reply";
    speechStatus.textContent = "Audio is ready. Tap play in the audio player to hear the reply.";
  }
}

async function loadSpeech() {
  if (!speechReplyId || !speechReady) return;
  if (speechURL) { replyAudio.currentTime = 0; await playSpeech(); return; }
  const version = ++speechVersion;
  const controller = new AbortController();
  speechAbort?.abort();
  speechAbort = controller;
  const timeout = setTimeout(() => controller.abort(), 20_000);
  playReply.disabled = true;
  speechStatus.textContent = "Preparing spoken reply…";
  try {
    const response = await fetch(`/api/v1/executions/${speechReplyId}/speech`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({}), signal: controller.signal,
    });
    if (!response.ok) await readResponse(response);
    const blob = await response.blob();
    if (version !== speechVersion) return;
    speechURL = URL.createObjectURL(blob);
    replyAudio.src = speechURL;
    replyAudio.hidden = false;
    playReply.textContent = "Replay reply";
    speechStatus.textContent = "AI-generated speech is ready.";
    await playSpeech();
  } catch (error) {
    if (version !== speechVersion) return;
    speechStatus.textContent = error instanceof Error && error.name !== "AbortError"
      ? error.message : "Speech timed out. Tap Play reply to retry; your text reply is still available.";
  } finally {
    clearTimeout(timeout);
    if (version === speechVersion) { playReply.disabled = false; speechAbort = null; }
  }
}

function offerSpeech(id) {
  speechReplyId = id;
  speechReady = true;
  playReply.disabled = false;
  speechStatus.textContent = "AI-generated speech is available. Tap Play reply to listen.";
  if (speechAuto.checked) void loadSpeech();
}
playReply.addEventListener("click", () => void loadSpeech());
speechAuto.addEventListener("change", () => {
  if (speechAuto.checked) void loadSpeech();
  else { replyAudio.pause(); speechVersion++; speechAbort?.abort(); speechAbort = null; playReply.disabled = !speechReady; }
});
replyAudio.addEventListener("playing", () => { speechStatus.textContent = "Playing AI-generated reply."; });
replyAudio.addEventListener("ended", () => { speechStatus.textContent = "Playback finished. You can replay the reply."; });
replyAudio.addEventListener("error", () => {
  if (speechURL) speechStatus.textContent = "Audio could not play. Try reloading the page; the text reply is still available.";
});
window.addEventListener("pagehide", clearSpeech);

let mediaRecorder = null;
let mediaStream = null;
let audioChunks = [];
let timerInterval = null;
let stopTimeout = null;
let recordingStartedAt = 0;

function setBusy(isBusy) {
  sendButton.disabled = isBusy;
  recordButton.disabled = isBusy;
}

async function showResult(result) {
  resultPlaceholder.hidden = true;
  resultError.hidden = true;
  resultContent.hidden = false;
  document.querySelector("#result-kind").textContent = result.kind;
  document.querySelector("#result-transcript").textContent = result.transcript;
  document.querySelector("#result-command").textContent = result.command;
  document.querySelector("#result-reply").textContent = result.replyText;
  const execution = document.querySelector("#result-execution");
  execution.textContent = "No hardware action requested.";
  if (!result.execution) return;
  let job = result.execution;
  if (job.task === "display") offerSpeech(job.id);
  else speechStatus.textContent = "Waiting for device confirmation before speaking the result.";
  const started = Date.now();
  try {
    while (true) {
      execution.textContent = `${job.status}: ${job.message}`;
      if (!["queued", "executing"].includes(job.status)) {
        if (job.task === "command") offerSpeech(job.id);
        return;
      }
      if (Date.now() - started > 35_000) throw new Error("Confirmation timed out.");
      await new Promise((resolve) => setTimeout(resolve, 500));
      job = await readResponse(await request(`/api/v1/executions/${job.id}`, {}, 5000));
    }
  } catch {
    if (job.task === "command") speechStatus.textContent = "Confirmation unavailable. Spoken confirmation is withheld until the execution result is known.";
    execution.textContent = "Confirmation unavailable. Output state is unknown. Check the device before sending another command.";
  }

}

function showError(message) {
  resultPlaceholder.hidden = true;
  resultContent.hidden = true;
  resultError.hidden = false;
  document.querySelector("#error-message").textContent = message;
}

async function request(url, options = {}, timeoutMs = 70_000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const body = await response.text();
    return new Response(body, { status: response.status, headers: response.headers });
  } finally {
    clearTimeout(timeout);
  }
}

async function readResponse(response) {
  const body = await response.json().catch(() => null);
  if (response.status === 401) {
    window.location.assign("/login");
    throw new Error("Session expired. Sign in again; check the device before retrying a command.");
  }
  if (!response.ok) {
    throw new Error(body?.message || `Request failed with status ${response.status}.`);
  }
  return body;
}

textForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = textInput.value.trim();
  if (!text) return;

  clearSpeech();
  setBusy(true);
  sendButton.firstChild.textContent = "Working… ";
  try {
    const response = await request("/api/v1/interpret-text?execute=1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
    await showResult(await readResponse(response));
  } catch (error) {
    showError(`${error instanceof Error ? error.message : "Request failed."} If a command was submitted, check the device before retrying; its outcome may be unknown.`);
  } finally {
    setBusy(false);
    sendButton.firstChild.textContent = "Send to assistant ";
  }
});

document.querySelectorAll("[data-example]").forEach((button) => {
  button.addEventListener("click", () => {
    textInput.value = button.dataset.example;
    textInput.focus();
  });
});

function chooseAudioType() {
  const options = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
  return options.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function extensionForType(type) {
  if (type.includes("mp4")) return "m4a";
  if (type.includes("ogg")) return "ogg";
  return "webm";
}

function updateTimer() {
  const elapsed = Math.min(10, (Date.now() - recordingStartedAt) / 1000);
  timer.textContent = `00:${String(Math.floor(elapsed)).padStart(2, "0")}`;
}

function releaseMicrophone() {
  mediaStream?.getTracks().forEach((track) => track.stop());
  mediaStream = null;
}

function resetRecorder() {
  clearInterval(timerInterval);
  clearTimeout(stopTimeout);
  timerInterval = null;
  stopTimeout = null;
  recordButton.classList.remove("recording");
  recordVisual.classList.remove("recording");
  recordLabel.textContent = "Start recording";
  recordHint.textContent = "Your browser will ask for microphone permission. Maximum 10 seconds.";
  timer.textContent = "00:00";
}

async function uploadRecording(blob, mimeType) {
  setBusy(true);
  recordLabel.textContent = "Transcribing…";
  const formData = new FormData();
  formData.append("audio", blob, `recording.${extensionForType(mimeType)}`);

  try {
    const response = await request("/api/v1/voice?execute=1", { method: "POST", body: formData });
    await showResult(await readResponse(response));
  } catch (error) {
    showError(`${error instanceof Error ? error.message : "Audio request failed."} If a command was submitted, check the device before retrying; its outcome may be unknown.`);
  } finally {
    setBusy(false);
    resetRecorder();
  }
}

async function startRecording() {
  clearSpeech();
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    showError("Microphone recording requires HTTPS (or localhost) and a supported browser. Open the HTTPS address on your phone.");
    return;
  }

  setBusy(true);
  recordLabel.textContent = "Opening microphone…";
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    const mimeType = chooseAudioType();
    mediaRecorder = mimeType
      ? new MediaRecorder(mediaStream, { mimeType })
      : new MediaRecorder(mediaStream);
    audioChunks = [];
    let recordingFailed = false;

    mediaRecorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) audioChunks.push(event.data);
    });
    mediaRecorder.addEventListener("stop", () => {
      if (recordingFailed) return;
      const actualType = mediaRecorder.mimeType || mimeType || "audio/webm";
      const blob = new Blob(audioChunks, { type: actualType });
      releaseMicrophone();
      void uploadRecording(blob, actualType);
    }, { once: true });

    mediaRecorder.addEventListener("error", () => {
      recordingFailed = true;
      releaseMicrophone();
      resetRecorder();
      setBusy(false);
      showError("Recording failed. Try recording again.");
    }, { once: true });
    mediaRecorder.start();
    recordButton.disabled = false;
    recordingStartedAt = Date.now();
    recordButton.classList.add("recording");
    recordVisual.classList.add("recording");
    recordLabel.textContent = "Stop recording";
    recordHint.textContent = "Recording now. Click stop when you are finished.";
    updateTimer();
    timerInterval = setInterval(updateTimer, 200);
    stopTimeout = setTimeout(stopRecording, 10_000);
  } catch (error) {
    releaseMicrophone();
    resetRecorder();
    setBusy(false);
    showError(error instanceof Error ? error.message : "Microphone access was denied.");
  }
}

function stopRecording() {
  if (mediaRecorder?.state === "recording") {
    clearInterval(timerInterval);
    clearTimeout(stopTimeout);
    recordButton.disabled = true;
    recordLabel.textContent = "Preparing audio…";
    recordHint.textContent = "Sending the recording to Groq Whisper.";
    mediaRecorder.stop();
  }
}

recordButton.addEventListener("click", () => {
  if (mediaRecorder?.state === "recording") stopRecording();
  else void startRecording();
});

async function checkHealth() {
  try {
    const response = await fetch("/health");
    if (!response.ok) throw new Error();
    serverStatus.classList.add("online");
    serverStatus.querySelector("span:last-child").textContent = "Server online";
  } catch {
    serverStatus.classList.add("offline");
    serverStatus.querySelector("span:last-child").textContent = "Server offline";
  }
}

void checkHealth();


document.querySelector("#sign-out").addEventListener("click", async () => {
  clearSpeech();
  try {
    await readResponse(await request("/api/v1/session/logout", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }, 5000));
    window.location.assign("/login");
  } catch { showError("Unable to sign out. Check your connection and try again."); }
});
