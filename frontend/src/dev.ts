// Dev entry (npm run dev): embed a fixture as the document, then load the runtime.
const name = new URLSearchParams(location.search).get("fixture");
if (name) {
  const text = await (await fetch(`/fixtures/${name}.json`)).text();
  const script = document.createElement("script");
  script.type = "application/json";
  script.id = "stagekit-document";
  script.textContent = text;
  document.body.appendChild(script);
}
await import("./main");
export {};
