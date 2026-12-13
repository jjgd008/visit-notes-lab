// Multinomial Naive Bayes; authored fictional prompts only.
const examples = {
  visit: [
    'prepare for my first visit', 'questions for an initial appointment',
    'first time seeing a doctor', 'getting ready for a checkup',
    'meet a new doctor', 'what to bring to a new patient visit',
    'general checkup preparation', 'practice for a first appointment',
  ],
  follow: [
    'questions for my follow up', 'prepare for a return visit',
    'go back after the previous appointment', 'ask about progress since last time',
    'follow-up to check my progress', 'second appointment after a checkup',
    'questions for a followup appointment', 'check in with my doctor after my last visit',
  ],
  test: [
    'questions about an upcoming test', 'prepare for a lab appointment',
    'what to ask before a screening', 'how can i ask about getting results',
    'questions before a blood test', 'what should i bring to the lab',
    'when to expect test results', 'practice asking about a scan',
  ],
  other: [
    'hello there', 'is this a game', 'talk to me about soccer',
    'what is the weather', 'recommend a restaurant', 'write code',
    'fix my car', 'tell me a joke', 'thank you very much', 'what can you do',
  ],
};
const omit = new Set('a an the i my what to for at about how can should me in of is it help fictional made up practice questions question ask prepare preparation'.split(' '));
function tokens(input) {
  const words=(input.toLowerCase().replace(/follow[ -]?up/g,'followup').match(/[a-z]+/g)||[])
    .filter(word=>!omit.has(word));
  return [...words,...words.slice(1).map((word,i)=>words[i]+' '+word)];
}
const vocab = new Set();
const learned = Object.entries(examples).map(([label,rows]) => {
  const counts = new Map();
  let total = 0;
  for (const row of rows) for (const token of tokens(row)) {
    vocab.add(token);
    counts.set(token,(counts.get(token)||0)+1);
    total++;
  }
  return {label,counts,total};
});
export function classify(input) {
  const known = tokens(input).filter(token=>vocab.has(token));
  if (!known.length) return null;
  const ranked = learned.map(({label,counts,total})=>({
    label, score: known.reduce((sum,t)=>sum+Math.log(((counts.get(t)||0)+1)/(total+vocab.size)),0)
  })).sort((a,b)=>b.score-a.score);
  return ranked[0].label !== 'other' && ranked[0].score-ranked[1].score>=0.55 ? ranked[0].label : null;
}
