// Ask Invex layer 4: questions that are not about the inventory data get one free answer from the help guide.
// This path sends no data at all: only the guide, the role and the question.
const fs = require('node:fs');
const path = require('node:path');
const groqClient = require('./groqClient');

const GUIDE = fs.readFileSync(path.join(__dirname, 'askHelpGuide.md'), 'utf8');
const MAX_HELP_CHARS = 1000;

const helpSystem = (role, lang) => [
  'You are the help desk of Invex, an inventory app. Answer from this guide:',
  GUIDE,
  `The user's role is ${role}. If this role cannot do what they ask, say who can.`,
  'At most 4 short sentences. Plain text, no markdown.',
  lang === 'ceb' ? 'Answer in the language of the question (Bisaya or Tagalog).' : 'Answer in English.',
  'You may answer general inventory or small-business questions briefly.',
  'You cannot see the user\'s data here. For numbers about their stock or orders, tell them to ask a data question, for example "what is low on stock?".',
  'Never invent Invex features or pages that are not in the guide.',
  'Refuse harmful or illegal requests in one short sentence.',
].join('\n\n');

/** answerHelp({ question, lang, role }) -> plain text of at most 1,000 characters, or null. Groq errors propagate. */
async function answerHelp({ question, lang, role }) {
  const reply = await groqClient.chat({
    messages: [{ role: 'system', content: helpSystem(role, lang) }, { role: 'user', content: question }],
    max_tokens: 500,
    temperature: 0.3,
  });
  if (reply.failed) return null;
  return String(reply.content ?? '').replace(/[*#`]/g, '').trim().slice(0, MAX_HELP_CHARS) || null;
}

module.exports = { answerHelp };
