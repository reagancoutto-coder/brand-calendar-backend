'use strict';

// Ported 1:1 from the Swift app's AnthropicService.swift so the AI behavior is
// identical whether it's called directly or (now) through this backend.

function analyzeBrandPrompt(rawText, candidateColors) {
  const truncatedText = String(rawText || '').slice(0, 60000);

  const system = `You are a senior brand strategist and designer. You read brand guideline documents and extract \
a precise, structured summary: the color palette, typography, and brand voice. \
You respond with ONLY valid JSON matching the exact schema given — no markdown, no commentary, no code fences.`;

  const colorHint =
    !candidateColors || candidateColors.length === 0
      ? 'No colors were auto-sampled from the document; infer likely brand colors from any hex/Pantone/RGB values mentioned in the text, or leave the list sparse if truly unspecified.'
      : `Colors sampled from the document's pages (for reference, may include noise from photos/backgrounds — use judgment): ${candidateColors.join(', ')}`;

  const user = `Analyze the following brand guidelines text and ${colorHint}

Return ONLY JSON in exactly this shape:
{
  "colors": [{"name": "string", "hex": "#RRGGBB", "role": "primary|secondary|accent|neutral"}],
  "fonts": [{"name": "string", "role": "heading|body|accent|monospace", "notes": "string"}],
  "voice": {
    "summary": "2-4 sentence description of the brand's voice and personality",
    "traits": ["adjective", "..."],
    "doList": ["guideline the voice should follow", "..."],
    "dontList": ["thing to avoid", "..."],
    "targetAudience": "short description of who this brand speaks to",
    "contentPillars": ["recurring theme/topic 1", "..."]
  }
}

Guidelines text:
"""
${truncatedText}
"""`;

  return { system, user, maxTokens: 4096 };
}

function daysInMonthFor(monthStart) {
  // monthStart: JS Date for the 1st of the month (UTC).
  return new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0)).getUTCDate();
}

function generateCalendarPrompt({ profile, monthStart, platforms, postsPerWeek, campaignFocus }) {
  const daysInMonth = daysInMonthFor(monthStart);
  const monthString = `${monthStart.getUTCFullYear()}-${String(monthStart.getUTCMonth() + 1).padStart(2, '0')}`;

  const colorsDesc = (profile.colors || []).map((c) => `${c.name} (${c.hex}, ${c.role})`).join('; ');
  const fontsDesc = (profile.fonts || []).map((f) => `${f.name} (${f.role})`).join('; ');
  const platformsDesc = platforms.join(', ');
  const totalPosts = Math.max(1, Math.round((postsPerWeek / 7) * daysInMonth));
  const voice = profile.voice || {};

  const system = `You are a social media content strategist who writes on-brand, specific, non-generic content calendars. \
You always tailor captions to the brand's documented voice and never write filler like "Check out our amazing product!". \
You respond with ONLY valid JSON matching the exact schema given — no markdown, no commentary, no code fences.`;

  const user = `Brand: ${profile.name || ''}
Brand voice summary: ${voice.summary || ''}
Voice traits: ${(voice.traits || []).join(', ')}
Do: ${(voice.doList || []).join('; ')}
Don't: ${(voice.dontList || []).join('; ')}
Target audience: ${voice.targetAudience || ''}
Content pillars: ${(voice.contentPillars || []).join(', ')}
Brand colors: ${colorsDesc}
Brand fonts: ${fontsDesc}

Generate a content calendar for ${monthString} (${daysInMonth} days in the month).
Platforms to plan for: ${platformsDesc}
Target roughly ${postsPerWeek} posts per week, spread across the platforms above (~${totalPosts} posts total for the month). Vary the content pillar used day to day.
${campaignFocus ? `Special focus/campaign this month: ${campaignFocus}` : ''}

For each post, "visualDirection" should reference the brand's actual colors and fonts by name (not generic advice).
Dates must be real calendar dates within ${monthString}, formatted "YYYY-MM-DD".

Return ONLY JSON in exactly this shape:
{
  "posts": [
    {
      "date": "YYYY-MM-DD",
      "platform": "one of: ${platformsDesc}",
      "contentPillar": "string",
      "title": "short internal title",
      "caption": "the actual caption/copy, written in the brand's voice, ready to post",
      "hashtags": ["#tag", "..."],
      "visualDirection": "specific direction referencing brand colors/fonts/imagery",
      "callToAction": "string"
    }
  ]
}`;

  return { system, user, maxTokens: 8000 };
}

/** Builds the text prompt sent to Gemini to generate one post's graphic. */
function imageCreativePrompt({ profile, post, hasReferenceImages }) {
  const voice = profile.voice || {};
  const colorsDesc = (profile.colors || []).map((c) => `${c.name} (${c.hex})`).join(', ');
  const fontsDesc = (profile.fonts || []).map((f) => f.name).join(', ');

  const referenceNote = hasReferenceImages
    ? 'Reference images of this brand\'s real past posts are attached — match their visual style, color treatment, composition, and overall look closely. The new graphic should look like it belongs in the same feed as those references.'
    : 'No reference images were provided — use the brand colors, voice, and platform below to design something that reads as professional and cohesive on its own.';

  return `Create a social media graphic for the brand "${profile.name || 'this brand'}".
Platform: ${post.platform}
Content pillar / topic: ${post.contentPillar || post.title || ''}
Caption this graphic accompanies: ${post.caption || ''}
Visual direction notes: ${post.visualDirection || ''}
Brand colors to use: ${colorsDesc || 'use tasteful, cohesive colors that fit the mood of the caption'}
Typography style (for any on-image text): ${fontsDesc || 'clean, modern'}
Brand voice/personality: ${voice.summary || ''}

${referenceNote}

Design a polished, professional, square (1:1) social media graphic — not a generic stock-photo look, \
and not a mockup or template with placeholder text. Avoid watermarks, avoid meaningless filler text, \
and avoid spelling errors in any text you render on the image.`;
}

function regeneratePostPrompt({ profile, post, instruction }) {
  const voice = profile.voice || {};
  const dateStr = post.date; // expected "YYYY-MM-DD" already

  const system = `You are a social media content strategist. You rewrite a single content calendar post to better match \
the brand voice and any specific instruction given. Respond with ONLY valid JSON matching the schema — no markdown.`;

  const user = `Brand voice summary: ${voice.summary || ''}
Voice traits: ${(voice.traits || []).join(', ')}
Brand colors: ${(profile.colors || []).map((c) => `${c.name} (${c.hex})`).join('; ')}
Brand fonts: ${(profile.fonts || []).map((f) => f.name).join('; ')}

Current post (platform: ${post.platform}, date: ${dateStr}):
Title: ${post.title || ''}
Caption: ${post.caption || ''}
Hashtags: ${(post.hashtags || []).join(' ')}
Visual direction: ${post.visualDirection || ''}
CTA: ${post.callToAction || ''}

Instruction: ${instruction && instruction.trim() ? instruction : 'Improve this post to better match the brand voice.'}

Return ONLY JSON in exactly this shape:
{
  "date": "${dateStr}",
  "platform": "${post.platform}",
  "contentPillar": "string",
  "title": "string",
  "caption": "string",
  "hashtags": ["#tag"],
  "visualDirection": "string",
  "callToAction": "string"
}`;

  return { system, user, maxTokens: 2000 };
}

/**
 * Like regeneratePostPrompt, but conversational: takes the full back-and-forth for this post
 * instead of a single instruction, so each message can build on what was said before ("make it
 * funnier" → "actually make it a bit more subtle than that"). Also has the model decide whether
 * the requested change is about the writing or the visuals, so the app knows whether to also
 * kick off a fresh image generation.
 */
function chatRefinePostPrompt({ profile, post, conversation }) {
  const voice = profile.voice || {};
  const dateStr = post.date;
  const history = (conversation || [])
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`)
    .join('\n');

  const system = `You are a social media content strategist having an ongoing chat with a brand manager \
about ONE specific post. Each time they send a message, update the post to reflect their feedback while \
staying on-brand, taking the whole conversation history into account, not just the latest message in \
isolation. Respond with ONLY valid JSON matching the schema — no markdown, no commentary outside the JSON.`;

  const user = `Brand voice summary: ${voice.summary || ''}
Voice traits: ${(voice.traits || []).join(', ')}
Brand colors: ${(profile.colors || []).map((c) => `${c.name} (${c.hex})`).join('; ')}

Current post (platform: ${post.platform}, date: ${dateStr}):
Title: ${post.title || ''}
Caption: ${post.caption || ''}
Hashtags: ${(post.hashtags || []).join(' ')}
Visual direction: ${post.visualDirection || ''}
CTA: ${post.callToAction || ''}

Conversation so far:
${history || '(no previous messages — this is the first message)'}

Update the post based on the latest message above, in light of the whole conversation. Decide whether \
this change means the accompanying graphic should be regenerated too (true if they're asking for a \
visual/design change, false if it's purely about the wording).

Return ONLY JSON in exactly this shape:
{
  "date": "${dateStr}",
  "platform": "${post.platform}",
  "contentPillar": "string",
  "title": "string",
  "caption": "string",
  "hashtags": ["#tag"],
  "visualDirection": "string",
  "callToAction": "string",
  "assistantReply": "one short, friendly sentence confirming what you changed",
  "shouldRegenerateImage": true
}`;

  return { system, user, maxTokens: 2000 };
}

module.exports = {
  analyzeBrandPrompt,
  generateCalendarPrompt,
  regeneratePostPrompt,
  imageCreativePrompt,
  chatRefinePostPrompt,
  daysInMonthFor
};
