const BASE_URL = "https://download.privacy360.online";

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  const tab = tabs && tabs[0];
  const info = document.getElementById("tab-info");
  const url = (tab && tab.url) || "";
  const isYt = /youtube\.com|youtu\.be/i.test(url);
  info.textContent = isYt ? (tab.title || url) : "Open a YouTube video or playlist tab first.";

  document.getElementById("open-btn").addEventListener("click", () => {
    const target = isYt ? `${BASE_URL}/?url=${encodeURIComponent(url)}` : BASE_URL;
    chrome.tabs.create({ url: target });
  });

  document.getElementById("copy-cmd-btn").addEventListener("click", async () => {
    if (!isYt) return;
    const cmd = `yt-dlp -f "bestaudio/best" -x --audio-format mp3 --audio-quality 192K --embed-metadata --embed-thumbnail '${url.replace(/'/g, "''")}'`;
    try {
      await navigator.clipboard.writeText(cmd);
      document.getElementById("copy-cmd-btn").textContent = "Copied!";
    } catch {
      document.getElementById("copy-cmd-btn").textContent = "Copy failed";
    }
  });
});
