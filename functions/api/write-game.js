const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: CORS_HEADERS
  });
}

function safeText(value, fallback = '') {
  if (typeof value !== 'string') return fallback;
  return value.replace(/\s+/g, ' ').trim();
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function makeSystemPrompt() {
  return `你是一名小学语文写作闯关游戏的作文辅导老师。你的任务不是替学生凭空代写，而是根据学生在闯关中填写的素材，帮助学生整理成符合年级水平的作文草稿。

必须遵守：
1. 只输出 JSON 对象，不要输出 Markdown，不要输出代码块。
2. JSON 结构必须是：{"draft":"作文草稿","suggestions":["建议1","建议2","建议3"]}。
3. draft 必须是一篇完整作文，不要只是材料清单，也不要简单拼接学生输入。
4. 必须保留学生原本素材、真实想法和核心情节，不得编造与学生素材矛盾的内容。
5. 可以补充自然过渡句、必要动作描写、语言描写、心理描写、环境描写，但要适合该年级学生表达能力。
6. 语言要像小学生能写出的优秀考场作文，不要成人化、不要堆砌华丽辞藻。
7. 结构要有开头、中间、结尾；中间要按合理顺序展开，过渡自然，中心明确。
8. 如果学生素材太少，可以适度补充合理细节，但不能改变作文题目和中心。
9. 1—2年级按写话处理；3—6年级按习作/考场作文处理。
10. suggestions 给学生可执行的修改建议，语气友好，不能直接否定学生。`;
}

function makeUserPrompt(input) {
  const grade = clamp(input.grade, 1, 6);
  const gradeRule = input.gradeRule || {};
  const title = safeText(input.title, '未填写题目');
  const genre = safeText(input.genre, '自动判断');
  const task = safeText(input.task, 'generateDraft');
  const minWords = gradeRule.minWords || (grade <= 2 ? 80 : 300);
  const maxWords = gradeRule.maxWords || (grade <= 2 ? 180 : 600);
  const target = safeText(gradeRule.target, `${grade}年级作文`);
  const focus = safeText(gradeRule.focus, '内容清楚，语句通顺，表达真实。');
  const answerItems = Array.isArray(input.answerItems) ? input.answerItems : [];
  const answersText = answerItems.length
    ? answerItems.map((item, idx) => `${idx + 1}. ${safeText(item.label || item.key)}：${safeText(item.value)}`).join('\n')
    : JSON.stringify(input.answers || {}, null, 2);

  if (task === 'optimizeDraft') {
    return `请对学生已经生成并修改过的作文进行二次优化。

作文题目：${title}
年级：${grade}年级
作文类型：${genre}
年级目标：${target}
年级写作重点：${focus}
建议字数：${minWords}—${maxWords}字

学生前面闯关填写的素材：
${answersText}

学生当前作文草稿：
${safeText(input.currentDraft, '')}

优化要求：
1. 不要改变学生原有主题、人物、地点、主要事件和情感。
2. 把结构调整得更像考场作文：开头点题，中间具体，结尾自然呼应。
3. 加入自然过渡句，让段落衔接顺畅。
4. 适度增加细节描写，但不要写得过于成熟。
5. 控制在该年级合理表达水平和字数范围内。
6. 只输出 JSON。`;
  }

  return `请根据学生闯关填写的素材，生成一篇完整的作文范文草稿。

作文题目：${title}
年级：${grade}年级
作文类型：${genre}
年级目标：${target}
年级写作重点：${focus}
建议字数：${minWords}—${maxWords}字

学生闯关素材：
${answersText}

生成要求：
1. 不能简单把素材逐条拼接，要重新组织成一篇自然完整的作文。
2. 必须根据题目判断写作逻辑和先后顺序。
3. 用学生素材作为主要依据，补充自然过渡句，让作文读起来没有违和感。
4. 开头要自然入题；中间要有具体过程或画面；结尾要回应题目和感受。
5. 低年级用简单句，三四年级写清楚，五六年级适当突出中心和详略。
6. 不要生成超出小学生年龄认知的表达。
7. 只输出 JSON。`;
}

function extractJsonObject(text) {
  if (!text || typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch (_) {}
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch (_) {}
  }
  return null;
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Only POST is supported.' }, 405);
  }

  if (!env.DEEPSEEK_API_KEY) {
    return jsonResponse({
      error: '缺少 DEEPSEEK_API_KEY。请在 Cloudflare Pages 项目的 Settings → Environment variables 中添加 Secret。'
    }, 500);
  }

  let input;
  try {
    input = await request.json();
  } catch (error) {
    return jsonResponse({ error: '请求体不是有效 JSON。' }, 400);
  }

  const model = env.DEEPSEEK_MODEL || 'deepseek-chat';
  const apiUrl = env.DEEPSEEK_API_URL || 'https://api.deepseek.com/chat/completions';

  const deepseekPayload = {
    model,
    messages: [
      { role: 'system', content: makeSystemPrompt() },
      { role: 'user', content: makeUserPrompt(input) }
    ],
    temperature: 0.72,
    max_tokens: 2200,
    response_format: { type: 'json_object' }
  };

  let deepseekResp;
  try {
    deepseekResp = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.DEEPSEEK_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(deepseekPayload)
    });
  } catch (error) {
    return jsonResponse({ error: '无法连接 DeepSeek API。', detail: String(error && error.message ? error.message : error) }, 502);
  }

  const rawText = await deepseekResp.text();

  if (!deepseekResp.ok) {
    return jsonResponse({
      error: `DeepSeek API 请求失败：${deepseekResp.status}`,
      detail: rawText.slice(0, 1000)
    }, 502);
  }

  let apiData;
  try {
    apiData = JSON.parse(rawText);
  } catch (error) {
    return jsonResponse({ error: 'DeepSeek 返回内容不是有效 JSON。', detail: rawText.slice(0, 1000) }, 502);
  }

  const content = apiData && apiData.choices && apiData.choices[0] && apiData.choices[0].message
    ? apiData.choices[0].message.content
    : '';

  const parsed = extractJsonObject(content);
  if (!parsed || typeof parsed.draft !== 'string') {
    return jsonResponse({
      error: 'DeepSeek 没有按要求返回作文 JSON。',
      detail: String(content).slice(0, 1000)
    }, 502);
  }

  const suggestions = Array.isArray(parsed.suggestions)
    ? parsed.suggestions.map(item => String(item)).filter(Boolean).slice(0, 6)
    : [];

  return jsonResponse({
    draft: parsed.draft,
    suggestions,
    model
  });
}
