import {localReply, followupIntent} from './conversation.js';
import {classify} from './intent.js';
'use strict';
const $ = id => document.getElementById(id);
const thread = $('thread');
const initial = thread.firstElementChild.cloneNode(true);
const emergency = /\b(emergency|chest pain|can.?t breathe|trouble breathing|stroke|suicid\w*|kill myself|overdose|unconscious|severe bleeding)\b/i;
const personalAdvice = /\b(dose|dosage|diagnos\w*|prescrib\w*|should i take|which (medicine|drug)|treatment|symptom\w*|is this serious|interpret|results mean|can i wait)\b/i;
let busy = false;
let activeScenario = null;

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

async function checkStatus() {
  try {
    const response = await fetch('/api/status', {cache:'no-store', signal:AbortSignal.timeout(5000)});
    if (!response.ok) throw new Error();
    const state = await response.json();
    $('mode').textContent = state.connected ? 'Hosted AI available · fictional scenarios only' :
      'AI topic matcher · prepared replies';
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
  const intent=selectedScenario ? null : followupIntent(message,activeScenario);
  if (!selectedScenario) {
    if (!$('chat-consent').checked) {
      $('prompt').value=message;
      add('Visit guide','Check “Send my typed messages to OpenRouter” to chat with the model, or use a sample without sending your text.','bot');
      return;
    }
    busy=true; $('send').disabled=true; $('clear').disabled=true; $('send').textContent='Thinking…';
    try {
      const response=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({message,consent:true}),signal:AbortSignal.timeout(23000)});
      const data=await response.json();
      if (!response.ok || data.mode!=='hosted' || typeof data.reply!=='string') {
        $('prompt').value=message;
        add('Visit guide',data.error || 'The model did not answer. Try again shortly.','bot');
        return;
      }
      add('Hosted AI · '+data.model,data.reply,'bot');
      $('mode').textContent='Model: '+data.model+' · no medical advice';
    } catch {
      $('prompt').value=message;
      add('Visit guide','Can’t reach the model right now. Try again shortly.','bot');
    } finally {
      busy=false; $('send').disabled=false; $('clear').disabled=false; $('send').textContent='Send';
    }
    return;
  }
  if (!selectedScenario && !intent) {
    const reply = localReply(message, activeScenario);
    if (reply) { add('Visit guide', reply, 'bot'); return; }
  }
  const scenario = selectedScenario || (intent ? activeScenario : classify(message));
  if (!scenario) {
    add('Visit guide', activeScenario ? 'I can help with what to bring, what to say first, or what else to ask. Which would you like?' : 'Is this your first visit, a return visit, or a test? You can tell me in your own words.', 'bot');
    return;
  }
  busy = true;
  const buttons = [$('send'), $('clear'), ...document.querySelectorAll('.starter')];
  buttons.forEach(b => b.disabled = true);
  $('send').textContent = 'Loading…';
  try {
    const response = await fetch('/api/questions', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(intent ? {scenario,intent} : {scenario}), signal:AbortSignal.timeout(25000)
    });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!['guide','model','hosted'].includes(data.mode) || typeof data.reply !== 'string' || !data.reply.trim()) throw new Error();
    activeScenario = scenario;
    if (data.mode==='hosted') {
      add('Hosted AI · generated questions', data.reply, 'bot',
        {href:'https://medlineplus.gov/talkingwithyourdoctor.html',label:'More tips from MedlinePlus'});
      $('mode').textContent = 'Model: '+data.model+' · fictional scenarios only';
      return;
    }
    if (intent && data.mode === 'guide') { add('Visit guide · prepared reply', localReply(message,scenario), 'bot'); return; }
    add(data.mode === 'guide' ? (selectedScenario ? 'Practice guide · example' : 'AI-matched topic · prepared example') : 'Experimental local model · draft questions', data.reply, 'bot',
      data.mode === 'guide' ? {href:'https://medlineplus.gov/talkingwithyourdoctor.html',label:'More tips from MedlinePlus'} : null);
  } catch {
    const fallback=intent ? localReply(message,scenario) : null;
    add('Practice guide', fallback || 'Couldn’t load the questions just now. Try this example again in a moment.', 'bot');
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
  activeScenario = null;
  thread.replaceChildren(initial.cloneNode(true));
  $('prompt').value = '';
  $('prompt').focus();
});
$('form').addEventListener('submit', event => {
  event.preventDefault();
  ask($('prompt').value.trim());
});
checkStatus();
