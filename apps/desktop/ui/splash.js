// The shell calls say() with each step, and with error=true when signald can't be reached.
window.say = (text, error = false) => {
  const status = document.getElementById('status');
  status.textContent = text;
  document.body.classList.toggle('failed', Boolean(error));
};
