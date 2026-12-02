const fileInput = document.querySelector("#file");
const picker = document.querySelector("#pick-image");
const sampleButton = document.querySelector("#use-sample");
const restoreButton = document.querySelector("#restore");
const original = document.querySelector("#original");
const restored = document.querySelector("#result");
const originalEmpty = document.querySelector("#original-empty");
const resultEmpty = document.querySelector("#result-empty");
const resultState = document.querySelector("#result-state");
const filename = document.querySelector("#filename");
const fileDetails = document.querySelector("#file-details");
const originalMeta = document.querySelector("#original-meta");
const timing = document.querySelector("#timing");
const download = document.querySelector("#download");
const message = document.querySelector("#message");

let selected = null;
let previewController = null;
let choice = 0;
let busy = false;
let gpuReady = false;
let maxUploadBytes = 32 * 1024 * 1024;

function updateControls() {
  picker.disabled = busy;
  fileInput.disabled = busy;
  sampleButton.disabled = busy;
  restoreButton.disabled = busy || !gpuReady || !selected;
}

function report(text, isError = false) {
  message.textContent = text;
  message.classList.toggle("error", isError);
}

function showImage(image, emptyState, blob) {
  if (image.hasAttribute("src")) {
    URL.revokeObjectURL(image.src);
    image.removeAttribute("src");
  }
  image.hidden = !blob;
  emptyState.hidden = Boolean(blob);
  if (blob) image.src = URL.createObjectURL(blob);
}

function clearResult() {
  showImage(restored, resultEmpty, null);
  timing.hidden = true;
  download.hidden = true;
  download.removeAttribute("href");
  resultState.textContent = "点击「开始校正」生成结果";
}

async function sendImage(path, file, options = {}) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "X-Image-Name": encodeURIComponent(file.name) },
    body: file,
    ...options,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "页面与本机服务通信失败，请重试。");
  }
  return response;
}

function fileSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function choose(file) {
  const current = ++choice;
  previewController?.abort();
  previewController = new AbortController();
  selected = null;
  showImage(original, originalEmpty, null);
  clearResult();
  filename.textContent = file.name;
  fileDetails.textContent = fileSize(file.size);
  originalMeta.textContent = "";
  updateControls();

  if (!/\.(jpe?g|png|webp|bmp|tiff?)$/i.test(file.name)) {
    report("请选择 JPG、PNG、WebP、BMP 或 TIFF 图片。", true);
    return;
  }
  if (!file.size || file.size > maxUploadBytes) {
    report("请选择大小在 32 MB 以内的非空图片。", true);
    return;
  }

  report("正在读取图片…");
  try {
    const response = await sendImage("/api/preview", file, { signal: previewController.signal });
    const preview = await response.blob();
    if (current !== choice) return;
    selected = file;
    const size = `${response.headers.get("X-Image-Width")} × ${response.headers.get("X-Image-Height")}`;
    originalMeta.textContent = size;
    fileDetails.textContent = `${size} · ${fileSize(file.size)}`;
    showImage(original, originalEmpty, preview);
    report("");
  } catch (error) {
    if (current === choice) report(error.message || "读取图片失败。", true);
  } finally {
    updateControls();
  }
}

async function chooseSample() {
  const requested = ++choice;
  previewController?.abort();
  selected = null;
  clearResult();
  updateControls();
  report("正在载入内置样图…");

  try {
    const response = await fetch("/sample.png");
    if (!response.ok) throw new Error("内置样图无法载入，请选择本地图片。");
    const blob = await response.blob();
    if (requested === choice) await choose(new File([blob], "input.png", { type: "image/png" }));
  } catch (error) {
    if (requested === choice) report(error.message, true);
  }
}

async function restore() {
  if (busy || !selected || !gpuReady) return;
  busy = true;
  clearResult();
  resultState.textContent = "正在用本机 GPU 校正…";
  report("图片较大时需要多等一会儿。");
  updateControls();

  try {
    const response = await sendImage("/api/restore", selected);
    showImage(restored, resultEmpty, await response.blob());
    const seconds = Number(response.headers.get("X-Inference-Seconds"));
    timing.textContent = `校正 ${seconds.toFixed(2)} 秒`;
    timing.hidden = false;
    download.href = restored.src;
    download.download = `${selected.name.replace(/\.[^.]+$/, "")}-校正.png`;
    download.hidden = false;
    report("校正完成。");
  } catch (error) {
    resultState.textContent = "点击「开始校正」重试";
    report(error.message || "校正失败。", true);
  } finally {
    busy = false;
    updateControls();
  }
}

function handlePickedFile(files) {
  if (busy || !files.length) return;
  if (files.length !== 1) {
    report("请一次选择一张图片。", true);
    return;
  }
  void choose(files[0]);
}

picker.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  handlePickedFile(fileInput.files);
  fileInput.value = "";
});
sampleButton.addEventListener("click", chooseSample);
restoreButton.addEventListener("click", restore);

picker.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (!busy) picker.classList.add("dragging");
});
picker.addEventListener("dragleave", (event) => {
  if (!picker.contains(event.relatedTarget)) picker.classList.remove("dragging");
});
picker.addEventListener("drop", (event) => {
  event.preventDefault();
  picker.classList.remove("dragging");
  handlePickedFile(event.dataTransfer.files);
});

async function connect() {
  const deviceStatus = document.querySelector("#device");
  const deviceText = document.querySelector("#device-text");
  try {
    const response = await fetch("/api/status");
    if (!response.ok) {
      const details = await response.json().catch(() => ({}));
      throw new Error(details.error || "无法连接本机 GPU 服务。");
    }
    const status = await response.json();
    gpuReady = true;
    maxUploadBytes = status.maxUploadBytes;
    deviceStatus.classList.add("ready");
    deviceText.textContent = status.device;
    updateControls();
    if (!choice) await chooseSample();
  } catch (error) {
    deviceStatus.classList.add("unavailable");
    deviceText.textContent = "本机 GPU 服务未连接";
    if (!choice) await chooseSample();
    report(error.message, true);
    updateControls();
  }
}

void connect();
