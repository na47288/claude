require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const cheerio = require('cheerio');
const Anthropic = require('@anthropic-ai/sdk');
const { YoutubeTranscript } = require('youtube-transcript');
const path = require('path');

const app = express();
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

app.use(cors());
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// YouTube 자막 추출
app.post('/api/youtube', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'URL이 필요합니다.' });

  try {
    const videoId = extractYoutubeId(url);
    if (!videoId) return res.status(400).json({ error: '유효한 YouTube URL이 아닙니다.' });

    const transcript = await YoutubeTranscript.fetchTranscript(videoId, { lang: 'ko' })
      .catch(() => YoutubeTranscript.fetchTranscript(videoId));

    const text = transcript.map(t => t.text).join(' ');
    res.json({ text: text.slice(0, 8000) });
  } catch (e) {
    res.status(500).json({ error: `자막을 가져오지 못했습니다: ${e.message}` });
  }
});

// 일반 URL 본문 추출
app.post('/api/url', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'URL이 필요합니다.' });

  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MindmapBot/1.0)' },
      timeout: 10000,
    });
    const html = await response.text();
    const $ = cheerio.load(html);

    // 불필요한 태그 제거
    $('script, style, nav, footer, header, aside, .ad, #ad').remove();

    const title = $('title').text().trim();
    const body = $('article, main, .content, #content, body').first().text()
      .replace(/\s+/g, ' ').trim();

    res.json({ text: `${title}\n\n${body}`.slice(0, 8000) });
  } catch (e) {
    res.status(500).json({ error: `페이지를 가져오지 못했습니다: ${e.message}` });
  }
});

// Claude API — 다이어그램 생성
app.post('/api/generate', async (req, res) => {
  const { text, diagramType, imageBase64, imageMediaType } = req.body;

  if (!text && !imageBase64) {
    return res.status(400).json({ error: '텍스트 또는 이미지가 필요합니다.' });
  }

  const systemPrompt = buildSystemPrompt(diagramType);

  const userContent = imageBase64
    ? [
        { type: 'image', source: { type: 'base64', media_type: imageMediaType || 'image/jpeg', data: imageBase64 } },
        { type: 'text', text: text ? `이미지와 함께 아래 텍스트도 참고하세요:\n${text}` : '이 이미지의 주요 내용을 분석해서 다이어그램으로 만들어주세요.' },
      ]
    : text;

  try {
    const message = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 4096,
      system: systemPrompt,
      messages: [{ role: 'user', content: userContent }],
    });

    const raw = message.content[0].text;
    const mermaidCode = extractMermaid(raw);
    const detectedType = detectType(mermaidCode);

    res.json({ mermaidCode, detectedType, raw });
  } catch (e) {
    res.status(500).json({ error: `Claude API 오류: ${e.message}` });
  }
});

function buildSystemPrompt(diagramType) {
  const typeInstructions = {
    auto: `내용을 분석해서 가장 적합한 Mermaid 다이어그램 타입을 선택하세요:
- 개념/아이디어 정리 → mindmap
- 순서/프로세스/조건분기 → flowchart TD
- 시간 흐름/연대기 → timeline
- 계층 구조/목차 → graph TD`,
    mindmap: 'Mermaid mindmap 형식을 사용하세요.',
    flowchart: 'Mermaid flowchart TD 형식을 사용하세요.',
    timeline: 'Mermaid timeline 형식을 사용하세요.',
    graph: 'Mermaid graph TD 형식을 사용하세요.',
  };

  return `당신은 콘텐츠를 분석해서 Mermaid 다이어그램 코드를 생성하는 전문가입니다.

규칙:
1. ${typeInstructions[diagramType] || typeInstructions.auto}
2. 반드시 \`\`\`mermaid ... \`\`\` 코드 블록 형식으로만 출력하세요.
3. 핵심 내용만 추려서 한눈에 파악할 수 있게 만드세요.
4. 한국어로 작성하세요 (단, 고유명사/브랜드명은 원어 유지).
5. 노드 텍스트에 특수문자(괄호 안의 괄호, 따옴표 등)가 있으면 이스케이프하거나 제거하세요.
6. 너무 많은 노드보다 중요한 내용 위주로 구조화하세요 (최대 30개 노드).`;
}

function extractMermaid(text) {
  const match = text.match(/```mermaid\n?([\s\S]*?)```/);
  return match ? match[1].trim() : text.trim();
}

function detectType(code) {
  if (code.startsWith('mindmap')) return 'mindmap';
  if (code.startsWith('timeline')) return 'timeline';
  if (code.startsWith('sequenceDiagram')) return 'sequence';
  if (code.startsWith('flowchart') || code.startsWith('graph')) return 'flowchart';
  return 'unknown';
}

function extractYoutubeId(url) {
  const patterns = [
    /youtube\.com\/watch\?v=([^&]+)/,
    /youtu\.be\/([^?]+)/,
    /youtube\.com\/embed\/([^?]+)/,
  ];
  for (const p of patterns) {
    const m = url.match(p);
    if (m) return m[1];
  }
  return null;
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🗺️  Mindmap Generator 실행 중: http://localhost:${PORT}`);
});
