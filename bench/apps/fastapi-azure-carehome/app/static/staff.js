(function () {
  const answer = document.getElementById("login-answer");

  async function post(path, body) {
    const reply = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await reply.json();
    if (!reply.ok) {
      throw new Error(typeof data.detail === "string" ? data.detail : "Please check what you typed.");
    }
    return data;
  }

  function setUpLogin(loginForm) {
    const resetForm = document.getElementById("reset-form");
    const token = window.location.hash.startsWith("#reset=")
      ? window.location.hash.slice("#reset=".length)
      : "";

    if (token) {
      loginForm.hidden = true;
      resetForm.hidden = false;
      history.replaceState(null, "", window.location.pathname);
    }

    document.getElementById("forgot").addEventListener("click", async () => {
      const email = loginForm.elements.email;
      if (!email.reportValidity()) return;
      try {
        await post("/api/auth/staff/forgot", { email: email.value });
        answer.textContent = "If this address is known, a link is on its way.";
      } catch (error) {
        answer.textContent = error.message;
      }
    });

    resetForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      try {
        await post("/api/auth/staff/reset", { token, password: resetForm.elements.password.value });
        resetForm.hidden = true;
        loginForm.hidden = false;
        answer.textContent = "Your new password is saved. You can sign in now.";
      } catch (error) {
        answer.textContent = error.message;
      }
    });
  }

  const loginForm = document.getElementById("login-form");
  if (loginForm) setUpLogin(loginForm);

  const policyEditor = document.getElementById("policy-editor");
  if (policyEditor) {
    policyEditor.hidden = document.body.dataset.role !== "manager";
  }
})();
