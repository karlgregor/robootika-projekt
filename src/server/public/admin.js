const $ = (selector) => document.querySelector(selector);
let settings;
let configurationId;
async function api(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || 'Request failed');
  configurationId = response.headers.get('X-Configuration-Execution') || configurationId;
  return data;
}
function notice(message) { $('#notice').textContent = message; }
function input(type, value, label) {
  const element = document.createElement('input'); element.type = type;
  if (type === 'checkbox') element.checked = value; else element.value = value;
  element.setAttribute('aria-label', label); return element;
}
function render() {
  $('#assistant-context').value = settings.context || '';
  $('#ai-enabled').checked = settings.aiEnabled;
  $('#questions-enabled').checked = settings.questionsEnabled;
  $('#log-transcripts').checked = settings.logTranscripts;
  $('#devices').replaceChildren();
  settings.devices.forEach((device, index) => {
    const editor = document.createElement('fieldset'); editor.className = 'device-editor';
    const legend = document.createElement('legend'); legend.textContent = device.name || `New device ${index + 1}`;
    const fields = document.createElement('div'); fields.className = 'device-fields';
    function field(title, element, className = '') {
      const label = document.createElement('label'); label.className = className;
      label.append(document.createTextNode(title), element); fields.append(label);
    }
    for (const [key, title, max] of [['name', 'Device name', 80], ['id', 'Unique ID', 32], ['description', 'Purpose and contextual hints', 500]]) {
      const element = input('text', device[key], title); element.required = true; element.maxLength = max;
      if (key === 'id') element.pattern = '[a-z][a-z0-9_-]{0,31}';
      element.oninput = () => { device[key] = element.value; notice('Unsaved changes.'); };
      field(title, element, key === 'description' ? 'device-description' : '');
    }
    const pin = document.createElement('select');
    for (let n = 3; n <= 12; n++) { const option = document.createElement('option'); option.value = n; option.textContent = `Uno D${n}`; pin.append(option); }
    pin.value = device.pin; pin.onchange = () => { device.pin = Number(pin.value); notice('Unsaved changes.'); };
    field('Output pin', pin);
    const polarity = document.createElement('select');
    for (const [value, title] of [['false', 'Active high — HIGH turns on'], ['true', 'Active low — LOW turns on']]) {
      const option = document.createElement('option'); option.value = value; option.textContent = title; polarity.append(option);
    }
    polarity.value = String(device.activeLow); polarity.onchange = () => { device.activeLow = polarity.value === 'true'; notice('Unsaved changes.'); };
    field('Output polarity', polarity);
    const enabled = input('checkbox', device.enabled, 'Device enabled');
    enabled.onchange = () => { device.enabled = enabled.checked; notice('Unsaved changes.'); }; field('Device enabled', enabled);
    const actions = document.createElement('div'); actions.className = 'toolbar';
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Remove device';
    remove.onclick = () => { settings.devices.splice(index, 1); render(); notice('Unsaved changes. Update any rules that refer to the removed device before saving.'); };
    actions.append(remove); editor.append(legend, fields, actions); $('#devices').append(editor);
  });
  if (!settings.devices.length) $('#devices').textContent = 'No custom devices yet. Add your first light, fan or other on/off output.';
  $('#add-device').disabled = settings.devices.length >= 10;
  $('#commands').replaceChildren();
  settings.commands.forEach((command) => {
    const row = document.createElement('div'); row.className = 'command-row';
    const enabled = input('checkbox', command.enabled, `Enable ${command.command}`);
    enabled.onchange = () => { command.enabled = enabled.checked; };
    const name = document.createElement('code'); name.textContent = command.command;
    const description = input('text', command.description, `${command.command} description`);
    description.maxLength = 500; description.required = true;
    description.oninput = () => { command.description = description.value; };
    row.append(enabled, name, description); $('#commands').append(row);
  });
  $('#rules').replaceChildren();
  settings.rules.forEach((rule, index) => {
    const row = document.createElement('div'); row.className = 'rule';
    const enabled = input('checkbox', rule.enabled, 'Enable phrase rule');
    enabled.onchange = () => { rule.enabled = enabled.checked; };
    const mode = document.createElement('select'); mode.setAttribute('aria-label', 'Rule matching');
    for (const [value, label] of [['semantic', 'Meaning / hint (AI)'], ['exact', 'Exact phrase']]) {
      const option = document.createElement('option'); option.value = value; option.textContent = label; mode.append(option);
    }
    mode.value = rule.matchMode || 'exact'; mode.onchange = () => { rule.matchMode = mode.value; };
    const phrase = input('text', rule.phrase, 'Meaning or phrase'); phrase.placeholder = 'e.g. The user hints that the room feels stuffy'; phrase.required = true; phrase.maxLength = 1000;
    phrase.oninput = () => { rule.phrase = phrase.value; };
    const command = document.createElement('select'); command.setAttribute('aria-label', 'Action');
    [...settings.commands.map((c) => c.command), ...settings.devices.flatMap((d) => [`DEVICE:${d.id}:ON`, `DEVICE:${d.id}:OFF`]), 'NONE'].forEach((value) => {
      const option = document.createElement('option'); option.value = value; option.textContent = value.startsWith('DEVICE:') ? `${settings.devices.find((d) => d.id === value.split(':')[1])?.name || value} — ${value.endsWith(':ON') ? 'Turn on' : 'Turn off'}` : value; command.append(option);
    });
    command.value = rule.command; command.onchange = () => { rule.command = command.value; };
    const reply = input('text', rule.replyText, 'Assistant reply'); reply.placeholder = 'Assistant says…'; reply.required = true; reply.maxLength = 1000;
    reply.oninput = () => { rule.replyText = reply.value; };
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Remove';
    remove.onclick = () => { settings.rules.splice(index, 1); render(); };
    row.append(enabled, mode, phrase, command, reply, remove); $('#rules').append(row);
  });
}
async function load() { settings = await api('/api/v1/admin/settings'); render(); }
async function refreshLogs() {
  const logs = await api('/api/v1/admin/logs');
  const nodes = logs.map((entry) => { const pre = document.createElement('pre'); pre.textContent = JSON.stringify(entry, null, 2); return pre; });
  $('#logs').replaceChildren(...nodes);
  if (!nodes.length) $('#logs').textContent = 'No activity yet.';
}
$('#settings-form').onsubmit = async (event) => {
  event.preventDefault(); $('#save').disabled = true;
  settings.aiEnabled = $('#ai-enabled').checked;
  settings.questionsEnabled = $('#questions-enabled').checked;
  settings.logTranscripts = $('#log-transcripts').checked;
  try {
    settings = await api('/api/v1/admin/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(settings) });
    render(); notice(configurationId ? 'Saved. Waiting for the Uno to confirm wiring changes…' : 'Saved. Settings are active.'); await refreshLogs();
  } catch (error) { notice(error.message); } finally { $('#save').disabled = false; }
};
for (const [selector, key] of [['#ai-enabled', 'aiEnabled'], ['#questions-enabled', 'questionsEnabled'], ['#log-transcripts', 'logTranscripts']]) {
  $(selector).onchange = () => { settings[key] = $(selector).checked; };
}
$('#assistant-context').oninput = () => { settings.context = $('#assistant-context').value; };
$('#add-device').onclick = () => {
  let n = 1; while (settings.devices.some((d) => d.id === `device-${n}`)) n++;
  const pin = Array.from({ length: 10 }, (_, i) => i + 3).find((p) => !settings.devices.some((d) => d.pin === p));
  if (pin === undefined) { notice('All available output pins are assigned.'); return; }
  settings.devices.push({ id: `device-${n}`, name: '', description: '', controller: 'uno', type: 'on-off', pin, activeLow: false, enabled: true });
  render(); notice('Unsaved changes. Give the device a name and describe when it should respond.');
};
$('#add-rule').onclick = () => { settings.rules.push({ phrase: '', command: 'NONE', replyText: '', enabled: true, matchMode: 'semantic' }); render(); notice('Unsaved changes.'); };
$('#reload').onclick = () => { load().then(() => notice('Saved settings loaded.')).catch((e) => notice(e.message)); };
$('#refresh').onclick = () => { refreshLogs().catch((e) => notice(e.message)); };
$('#clear').onclick = async () => { try { await api('/api/v1/admin/logs', { method: 'DELETE' }); await refreshLogs(); } catch (e) { notice(e.message); } };
$('#try-form').onsubmit = async (event) => {
  event.preventDefault(); $('#try-result').textContent = 'Processing…';
  try {
    const result = await api('/api/v1/interpret-text', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: $('#try-text').value }) });
    $('#try-result').textContent = JSON.stringify(result, null, 2); await refreshLogs();
  } catch (e) { $('#try-result').textContent = e.message; }
};
Promise.all([load(), refreshLogs()]).catch((e) => notice(e.message));
setInterval(() => { if ($('#auto-refresh').checked) refreshLogs().catch((e) => notice(e.message)); }, 3000);

setInterval(async () => {
  if (!configurationId) return;
  try {
    const result = await api(`/api/v1/executions/${configurationId}`);
    if (['queued', 'executing'].includes(result.status)) return;
    notice(result.status === 'succeeded' ? 'Saved. Uno confirmed the wiring configuration.' : `Settings saved, but wiring update ${result.status}: ${result.message} Check the controller before using the device. Save settings again to retry the wiring update.`);
    configurationId = undefined;
  } catch (error) { notice(error.message); configurationId = undefined; }
}, 1000);
