const form = document.querySelector("#login-form");
const error = document.querySelector("#login-error");
const button = form.querySelector("button");
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  button.disabled = true;
  button.textContent = "Signing in…";
  error.hidden = true;
  try {
    const response = await fetch("/api/v1/session/login", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: form.elements.password.value }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.message || "Sign-in failed. Try again.");
    form.reset();
    window.location.assign("/");
  } catch (problem) {
    error.textContent = problem instanceof Error ? problem.message : "Unable to sign in. Check your connection and try again.";
    error.hidden = false;
    form.elements.password.focus();
  } finally {
    button.disabled = false;
    button.textContent = "Sign in";
  }
});
