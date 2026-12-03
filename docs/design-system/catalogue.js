import { mountIcons } from "../../desktop/renderer/assets/icons.js";

mountIcons();
const capture = document.querySelector("#capture");
capture.addEventListener("click", () => {
  const active = capture.dataset.mode === "start";
  capture.dataset.mode = active ? "stop" : "start";
  capture.textContent = active ? "Stop transcription" : "Start transcription";
  document.querySelector("#state").textContent = active ? "Recording" : "Stopped";
  document.querySelector("#dot").className = active ? "status-dot recording" : "status-dot neutral";
});
const view = document.querySelector("#view");
const context = document.querySelector("#context");
view.addEventListener("click", () => {
  context.hidden = !context.hidden;
  view.setAttribute("aria-expanded", String(!context.hidden));
});
document.querySelector("#setup").addEventListener("click", () => document.querySelector("#example-dialog").showModal());
const accessExample = document.querySelector("#access-example");
document.querySelector("#access-check").addEventListener("click", (event) => {
  const verified = accessExample.dataset.ready !== "true";
  accessExample.dataset.ready = String(verified);
  document.querySelector("#access-checkmark").hidden = !verified;
  document.querySelector("#access-status").textContent = verified ? "Verified" : "Needs access check";
  event.currentTarget.textContent = verified ? "Reset example" : "Check access";
});
