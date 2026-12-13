// Local, scoped conversation. No user text is sent to a model.
const next = {
  visit: 'You could ask: “What are the next steps, and can I get a written summary?”',
  follow: 'You could ask: “What should I keep track of before my next visit?”',
  test: 'You could ask: “When and how will I hear about the results?”',
};
const prepare = {
  visit: 'Write down the main thing you want to discuss and two questions. For the practice visit, we can turn those into a short opening line.',
  follow: 'Make a short list of what has changed since the last visit and what you still want to ask about.',
  test: 'Ask the clinic whether you need to do anything before the test, and who to contact with questions afterward.',
};
const opening = {
  visit: 'You could start with: “There’s one thing I want to make sure we talk about today.”',
  follow: 'You could start with: “Can we go over what’s changed since my last visit?”',
  test: 'You could start with: “Could you explain what this test is for and when I’ll hear back?”',
};
export function localReply(input, scenario) {
  const t = input.toLowerCase().trim().replace(/[.!?,]+$/,'').replace(/\s+/g,' ');
  const active = Object.hasOwn(next,scenario) ? scenario : null;
  if (/^(hi|hey|hello|yo|hiya|sup)( (there|timmy|slop|bot|buddy|bro))?$/.test(t))
    return 'Hey! I can help you practice what to ask at a visit. What are you getting ready for?';
  if (/^(thanks|thank you|thx|ty)( so much| very much| bro)?$/.test(t))
    return active ? 'You’re welcome! Want another question to bring along?' : 'You’re welcome!';
  if (/^(what can you (do|help with)|how (does this|do you) work|help|what is this|are you (ai|real))$/.test(t))
    return 'I help you make a short list of questions for a checkup, follow-up, or test. You can type in your own words. I don’t diagnose or give medical advice.';
  if (active && /^(anything else|what else( should i ask)?|and then( what)?|what about after(wards)?|(give me |suggest |what.s )?(another|one more)( question)?|next( question)?)$/.test(t))
    return next[active];
  if (active && /^(what should i (bring|write down|do (first|before(hand)?))|how (should i|do i|can i) (get ready|prepare))$/.test(t))
    return prepare[active];
  if (active && /^(what (do|should|could) i say( first)?|how (do|should|can) i (say (it|that)|start|ask (that|it)))$/.test(t))
    return opening[active];
  if (/^(why (that|this|ask that)( question)?|what do you mean|can you explain (that|it))$/.test(t) && active)
    return 'That question gives you a clear next step instead of leaving you guessing. Want a different way to ask it?';
  if (/^(i (don.t know|m not sure|’m not sure)|not sure|idk|what do i start with)$/.test(t))
    return 'No problem. Is it your first appointment, are you going back, or are you preparing for a test?';
  return null;
}

export function followupIntent(input,scenario) {
  if (!Object.hasOwn(next,scenario)) return null;
  const reply=localReply(input,scenario);
  if (reply===next[scenario]) return 'next';
  if (reply===prepare[scenario]) return 'prepare';
  if (reply===opening[scenario]) return 'wording';
  if (reply?.startsWith('That question gives')) return 'explain';
  return null;
}
