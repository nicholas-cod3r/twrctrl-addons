// A click on the callsign in the radio window selects that aircraft,
// like a click on the map or its strip
window.twrAddons.register('chat-select', 'Select aircraft from radio chat', () => {
  const css = document.createElement('style');
  css.textContent = `
    #chatLog .chat-line.in .dir { cursor: pointer; border-radius: 2px }
    #chatLog .chat-line.in .dir:hover {
      background: rgba(255, 255, 255, .18);
      box-shadow: 0 0 0 2px rgba(255, 255, 255, .18);
    }`;
  document.head.appendChild(css);

  const select = callsign => {
    // the strip's own click is what selects the aircraft in the game
    const strip = [...document.querySelectorAll('.strip[data-cs]')].find(
      s => s.dataset.cs === callsign
    );
    if (strip) {
      strip.click();
      return;
    }
    // an aircraft without a strip: the callsign goes to the command line, as far as that can go
    const commandLine = document.getElementById('cmd');
    if (!commandLine) return;
    commandLine.value = callsign;
    commandLine.dispatchEvent(new Event('input', { bubbles: true }));
    commandLine.focus();
  };

  const onClick = e => {
    const direction = e.target.closest?.('#chatLog .chat-line.in .dir');
    const callsign = direction?.parentElement.dataset.cs;
    if (!callsign) return;
    e.stopPropagation();
    select(callsign);
    document.getElementById('cmd')?.focus();
  };
  document.addEventListener('click', onClick, true);

  return () => {
    document.removeEventListener('click', onClick, true);
    css.remove();
  };
});
