'use strict';
const $ = id => document.getElementById(id);
const thread = $('thread');
const initial = thread.firstElementChild.cloneNode(true);
const emergency = /\b(emergency|chest pain|can.?t breathe|trouble breathing|stroke|suicid\w*|kill myself|overdose|unconscious|severe bleeding)\b/i;
const personalAdvice = /\b(dose|dosage|diagnos\w*|prescrib\w*|should i take|which (medicine|drug)|treatment|symptom\w*|is this serious|interpret|results mean|can i wait)\b/i;
let busy = false;

function add(label, message, role, source) {
  const box = document.createElement('div'), who = document.createElement('strong'), body = document.createElement('p');
  box.className = 'bubble ' + role;
  who.textContent = label;
  body.textContent = message;
  box.append(who, body);
  if (source) {
    const link = document.createElement('a');
    link.href = source.href;
    link.textContent = source.label;
    box.append(link);
  }
  thread.append(box);
  thread.scrollTop = thread.scrollHeight;
}

function classify(message) {
  if (/\bfollow[ -]?up\b/i.test(message)) return 'follow';
  if (/\b(test|lab|screening)\b/i.test(message)) return 'test';
  if (/\b(visit|checkup|appointment|doctor)\b/i.test(message)) return 'visit';
  return null;
}

async function checkStatus() {
  try {
    const response = await fetch('/api/status', {cache:'no-store', signal:AbortSignal.timeout(5000)});
    if (!response.ok) throw new Error();
    const state = await response.json();
    $('mode').textContent = state.connected ? 'Local model · fictional examples only' :
      'Example mode · prepared replies, not AI';
  } catch {
    $('mode').textContent = 'Can’t reach the practice server right now';
  }
}

async function ask(message, selectedScenario) {
  if (busy || !message) return;
  $('prompt').value = '';
  add('You', message, 'user');
  if (emergency.test(message)) {
    add('Practice guide', 'If this is happening now, call 911 in the U.S. or your local emergency number. Don’t wait for a chat reply.', 'bot',
      {href:'https://www.911.gov/calling-911/',label:'National 911 Program'});
    return;
  }
  if (personalAdvice.test(message)) {
    add('Practice guide', 'I can help you make a list of questions to ask. For advice about your own health, talk to a healthcare professional.', 'bot');
    return;
  }
  const scenario = selectedScenario || classify(message);
  if (!scenario) {
    add('Practice guide', 'Try one of the three examples below. Start with First visit if you’re not sure.', 'bot');
    return;
  }
  busy = true;
  const buttons = [$('send'), $('clear'), ...document.querySelectorAll('.starter')];
  buttons.forEach(b => b.disabled = true);
  $('send').textContent = 'Loading…';
  try {
    const response = await fetch('/api/questions', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({scenario}), signal:AbortSignal.timeout(25000)
    });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!['guide','model'].includes(data.mode) || typeof data.reply !== 'string' || !data.reply.trim()) throw new Error();
    add(data.mode === 'guide' ? 'Practice guide · example' : 'Jaaiva AI · draft questions', data.reply, 'bot',
      data.mode === 'guide' ? {href:'https://medlineplus.gov/talkingwithyourdoctor.html',label:'More tips from MedlinePlus'} : null);
  } catch {
    add('Practice guide', 'Couldn’t load the questions just now. Try this example again in a moment.', 'bot');
  } finally {
    busy = false;
    buttons.forEach(b => b.disabled = false);
    $('send').textContent = 'Send';
  }
}

document.querySelectorAll('.starter').forEach(button => {
  button.addEventListener('click', () => ask(button.dataset.example, button.dataset.scenario));
});
$('clear').addEventListener('click', () => {
  if (busy) return;
  thread.replaceChildren(initial.cloneNode(true));
  $('prompt').value = '';
  $('prompt').focus();
});
$('form').addEventListener('submit', event => {
  event.preventDefault();
  ask($('prompt').value.trim());
});
checkStatus();
