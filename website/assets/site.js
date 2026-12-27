async function copyCommand(sample, text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Plain HTTP and restricted contexts may lack clipboard access.
    const label = document.createElement('label');
    label.className = 'manual-label';
    label.textContent = 'Select and copy the example below.';
    const field = document.createElement('textarea');
    field.className = 'manual';
    field.readOnly = true;
    field.rows = 4;
    field.value = text;
    label.append(field);
    sample.append(label);
    field.focus({ preventScroll: true });
    field.select();
    try {
      if (document.execCommand('copy')) {
        label.remove();
        return true;
      }
    } catch { /* Leave the selection available for manual copying. */ }
    field.scrollIntoView({ block: 'nearest' });
    return false;
  }
}

const copyStatus = document.getElementById('copy-status');
for (const sample of document.querySelectorAll('.sample')) {
  const button = document.getElementById('copy-button').content.firstElementChild.cloneNode(true);
  const label = button.querySelector('span');
  const bar = sample.querySelector('.sample-bar');
  const step = bar.textContent;
  button.setAttribute('aria-label', 'Copy example for ' + step);
  bar.append(button);
  let timer;
  button.addEventListener('click', async () => {
    clearTimeout(timer);
    sample.querySelector('.manual-label')?.remove();
    copyStatus.textContent = '';
    const copied = await copyCommand(sample, sample.querySelector('code').textContent);
    copyStatus.textContent = copied ? 'Copied example for ' + step : 'Copy the selected text manually.';
    if (copied) {
      button.focus({ preventScroll: true });
      label.textContent = 'Copied';
      timer = setTimeout(() => { label.textContent = 'Copy'; }, 2000);
    }
  });
}

// Leave all examples readable when scripts are disabled.
for (const group of document.querySelectorAll('.tabs')) {
  const list = document.createElement('div');
  list.className = 'tablist';
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', group.dataset.label);
  const panels = Array.from(group.querySelectorAll('.panel'));
  const buttons = panels.map((panel, index) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = panel.id + '-tab';
    tab.textContent = panel.dataset.tab;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.tabIndex = 0;
    tab.addEventListener('click', () => select(index));
    tab.addEventListener('keydown', event => {
      const count = panels.length;
      let next;
      switch (event.key) {
        case 'ArrowLeft': next = (index + count - 1) % count; break;
        case 'ArrowRight': next = (index + 1) % count; break;
        case 'Home': next = 0; break;
        case 'End': next = count - 1; break;
        default: return;
      }
      event.preventDefault();
      select(next);
      buttons[next].focus();
    });
    list.append(tab);
    return tab;
  });
  function select(index) {
    buttons.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      panels[i].hidden = i !== index;
    });
  }
  select(0);
  group.prepend(list);
}
