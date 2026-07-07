import express from "express";
import cors from "cors";

const app = express();
app.use(cors());
app.use(express.json());

const OPEN_WEBUI_API_KEY = process.env.OPEN_WEBUI_API_KEY;
const EC2_PUBLIC_IP = process.env.EC2_PUBLIC_IP;
const PORT = Number(process.env.PORT) || 3000;

// ==========================================
// Optimized Streaming API Endpoint
// ==========================================
app.post("/api/chat", async (req, res) => {
  const { message, history } = req.body;

  if (!OPEN_WEBUI_API_KEY || !EC2_PUBLIC_IP) {
    return res.status(500).json({ error: "Missing backend configuration variables." });
  }

  try {
    const formattedMessages = [];

    // Inject a general system instruction to guide the self-hosted model to use its knowledge base
    formattedMessages.push({
      role: "system",
      content: "You are the official PAU Knowledgebase Assistant for Pan-Atlantic University (PAU). " +
               "Your goal is to provide accurate, helpful, and professional information about PAU policies, guidelines, systems, and academic rules. " +
               "Always prioritize the official university documents, guidelines, and files provided in your knowledge base. " +
               "Rely strictly on retrieved knowledge and attached documents rather than pre-trained general assumptions. " +
               "If a specific detail is not found in the university documents, politely inform the user that you don't have that information in your official records."
    });

    if (Array.isArray(history)) {
      history.forEach((turn: any) => {
        if (turn.role && turn.content) {
          formattedMessages.push({ role: turn.role, content: turn.content });
        }
      });
    }
    formattedMessages.push({ role: "user", content: message });

    // Set up connection to Open WebUI completions endpoint
    // NOTE: added an explicit timeout via AbortController so we get a clear
    // "timed out" error instead of a generic "fetch failed" if EC2 is slow to respond.
    const controller = new AbortController();
    const timeoutMs = 55000; // adjust upward if your model genuinely needs longer
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      response = await fetch(`http://${EC2_PUBLIC_IP}:8080/api/chat/completions`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${OPEN_WEBUI_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: "pau-policy-assistant",
          messages: formattedMessages,
          stream: true // <--- TURN STREAMING ON HERE
        }),
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!response.ok) {
      const upstreamBody = await response.text().catch(() => "");
      console.error("Upstream error:", response.status, upstreamBody);
      return res.status(response.status).json({
        error: "Upstream instance error.",
        status: response.status,
        upstreamBody
      });
    }

    // Set headers to pass raw event streams cleanly to the browser
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');

    // Pipe the incoming data bytes directly into your frontend response handler
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();

    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(decoder.decode(value));
      }
    }
    res.end();

  } catch (error: any) {
    // Surface the real underlying cause (ECONNREFUSED, ETIMEDOUT, ENOTFOUND, AbortError, etc.)
    // Node's fetch wraps the actual network error inside `error.cause`.
    const causeMessage =
      error?.cause?.message ||
      (typeof error?.cause === "string" ? error.cause : null) ||
      error?.cause?.code ||
      "no cause available";

    const isAbort = error?.name === "AbortError";

    console.error("Chat handler error:", {
      message: error.message,
      name: error.name,
      cause: error.cause,
      code: error?.cause?.code
    });

    res.status(500).json({
      error: isAbort ? "Request to EC2 timed out." : error.message,
      cause: causeMessage,
      code: error?.cause?.code || (isAbort ? "TIMEOUT" : undefined)
    });
  }
});

// ==========================================
// Updated UI Interface Supporting Live Streams
// ==========================================
app.get("/", (req, res) => {
  const isWebUIConfigured = !!OPEN_WEBUI_API_KEY;
  const isIPConfigured = !!EC2_PUBLIC_IP;
  const allConfigured = isWebUIConfigured && isIPConfigured;

  res.send(`
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>PAU Knowledgebase Assistant & Gateway</title>
      <script src="https://cdn.tailwindcss.com"></script>
      <script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script>
      <link rel="preconnect" href="https://fonts.googleapis.com">
      <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
      <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@300;400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
      <style>
        body { font-family: 'Plus Jakarta Sans', sans-serif; }

        /* Markdown rendering styles */
        .content-container h1, .content-container h2, .content-container h3, .content-container h4 {
          color: #0f172a;
          font-weight: 700;
          margin-top: 1rem;
          margin-bottom: 0.5rem;
        }
        .content-container h1 { font-size: 1.4rem; }
        .content-container h2 { font-size: 1.25rem; border-bottom: 1px solid #e2e8f0; padding-bottom: 0.25rem; }
        .content-container h3 { font-size: 1.1rem; font-weight: 600; }
        .content-container h4 { font-size: 1rem; font-weight: 600; }
        .content-container p { margin-bottom: 0.75rem; line-height: 1.6; }
        .content-container p:last-child { margin-bottom: 0; }
        .content-container ul { list-style-type: disc; padding-left: 1.25rem; margin-bottom: 0.75rem; }
        .content-container ol { list-style-type: decimal; padding-left: 1.25rem; margin-bottom: 0.75rem; }
        .content-container li { margin-bottom: 0.25rem; }
        .content-container strong { font-weight: 600; color: #1e293b; }
        .content-container blockquote { border-left: 3px solid #cbd5e1; padding-left: 0.75rem; color: #475569; font-style: italic; margin-bottom: 0.75rem; }
        .content-container pre { background: #f1f5f9; padding: 0.75rem; border-radius: 0.5rem; overflow-x: auto; margin-bottom: 0.75rem; font-family: 'JetBrains Mono', monospace; font-size: 0.85em; border: 1px solid #e2e8f0; }
        .content-container code { background: #f1f5f9; padding: 0.125rem 0.25rem; border-radius: 0.25rem; font-family: 'JetBrains Mono', monospace; font-size: 0.9em; color: #4f46e5; }
        .content-container pre code { background: none; padding: 0; font-size: inherit; color: inherit; }
        .content-container a { color: #4f46e5; text-decoration: underline; }
        .content-container table { width: 100%; border-collapse: collapse; margin-bottom: 1rem; font-size: 0.9em; }
        .content-container th, .content-container td { border: 1px solid #e2e8f0; padding: 0.5rem 0.75rem; text-align: left; }
        .content-container th { background-color: #f8fafc; font-weight: 600; }
      </style>
    </head>
    <body class="bg-[#f8fafc] text-[#0f172a] h-screen flex flex-col justify-between overflow-hidden">

      <header class="bg-[#1e293b] text-white border-b border-slate-700/50 shadow-md shrink-0">
        <div class="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between">
          <div class="flex items-center space-x-3">
            <div class="w-10 h-10 bg-indigo-600 rounded-lg flex items-center justify-center font-bold text-lg text-white">PAU</div>
            <div>
              <h1 class="text-base md:text-lg font-bold text-white">PAU Knowledgebase Assistant</h1>
              <p class="text-xs text-slate-400">Microsoft Teams Integration Pipeline</p>
            </div>
          </div>
          <div class="flex items-center space-x-2 bg-slate-800/60 px-3 py-1.5 rounded-full border border-slate-700/50">
            <span class="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
            <span class="text-xs font-semibold text-slate-300">GATEWAY ACTIVE</span>
          </div>
        </div>
      </header>

      <main class="max-w-7xl mx-auto px-6 py-6 flex-grow w-full overflow-hidden flex flex-col lg:flex-row gap-6 min-h-0">
        <section class="w-full lg:w-5/12 flex flex-col gap-5 overflow-y-auto pr-1">
          <div class="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-sm">
            <h2 class="text-xl font-extrabold text-slate-900">PAU Knowledgebase Assistant</h2>
            <p class="text-slate-600 mt-2 text-xs leading-relaxed">This gateway handles token proxying, feeding incoming tab requests directly to your cloud infrastructure sandbox layer.</p>
            <div class="mt-4 p-4 rounded-xl bg-slate-50 border flex items-center justify-between">
              <span class="text-xs font-bold text-slate-800">AWS EC2 Status</span>
              ${allConfigured ? '<span class="text-xs font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-md border border-emerald-200">✓ Fully Connected</span>' : '<span class="text-xs font-bold text-amber-700 bg-amber-50 px-2.5 py-1 rounded-md border border-amber-200">⚠ Disconnected</span>'}
            </div>
          </div>
        </section>

        <section class="w-full lg:w-7/12 flex flex-col bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden min-h-0">
          <div id="chat-box" class="flex-1 p-5 overflow-y-auto space-y-4 bg-[#fafbfc]">
            <div class="text-left flex items-start gap-2.5">
              <div class="w-8 h-8 rounded-full bg-indigo-600 flex items-center justify-center text-white text-xs font-bold shrink-0">AI</div>
              <div class="bg-white border border-slate-200 p-3.5 rounded-2xl text-xs text-slate-700 max-w-[85%] leading-relaxed" style="white-space: pre-wrap;">👋 Hi there! Welcome to the PAU Knowledge Assistant . I'm here to help you with anything related to Pan-Atlantic University — whether you're a student, staff member, or just curious! You can ask me things like:

📅 “What’s the academic calendar for this semester?”
🏫 “Where can I find the School of Media and Communication?”
💻 “How do I access my student portal?”
📚 “What courses are offered in the Lagos Business School?”
🧾 “How do I apply for a transcript?”
Just type your question, and I’ll do my best to help!</div>
            </div>
          </div>

          <div class="p-4 bg-white border-t border-slate-100 shrink-0">
            <div class="flex gap-2">
              <button id="reset-btn" class="bg-slate-100 hover:bg-slate-200 text-slate-600 font-medium text-xs px-4 py-2.5 rounded-xl transition shadow-sm">Reset</button>
              <input id="user-input" type="text" class="flex-1 border rounded-xl px-4 py-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/20 bg-slate-50/50" placeholder="Ask a campus policy question...">
              <button id="send-btn" class="bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-xs px-5 py-2.5 rounded-xl shadow-sm transition">Send ➔</button>
            </div>
          </div>
        </section>
      </main>

      <script>
        const chatBox = document.getElementById('chat-box');
        const userInput = document.getElementById('user-input');
        const sendBtn = document.getElementById('send-btn');
        const resetBtn = document.getElementById('reset-btn');
        let history = [];

        function resetChat() {
          history = [];
          chatBox.innerHTML = \`
            <div class="text-left flex items-start gap-2.5">
              <div class="w-8 h-8 rounded-full bg-indigo-600 flex items-center justify-center text-white text-xs font-bold shrink-0">AI</div>
              <div class="bg-white border border-slate-200 p-3.5 rounded-2xl text-xs text-slate-700 max-w-[85%] leading-relaxed" style="white-space: pre-wrap;">👋 Hi there! Welcome to the PAU Knowledge Assistant . I'm here to help you with anything related to Pan-Atlantic University — whether you're a student, staff member, or just curious! You can ask me things like:

📅 “What’s the academic calendar for this semester?”
🏫 “Where can I find the School of Media and Communication?”
💻 “How do I access my student portal?”
📚 “What courses are offered in the Lagos Business School?”
🧾 “How do I apply for a transcript?”
Just type your question, and I’ll do my best to help!</div>
            </div>
          \`;
          userInput.value = '';
        }

        function appendContainer(role) {
          const div = document.createElement('div');
          div.className = role === 'user' ? 'flex justify-end' : 'flex justify-start';

          if (role === 'user') {
            div.innerHTML = \`<div class="bg-indigo-600 text-white px-4 py-2.5 rounded-2xl max-w-[85%] text-xs leading-relaxed" style="white-space: pre-wrap;"></div>\`;
          } else {
            div.innerHTML = \`
              <div class="flex items-start gap-2.5 w-full">
                <div class="w-8 h-8 rounded-full bg-indigo-600 flex items-center justify-center text-white text-xs font-bold shrink-0">AI</div>
                <div class="content-container bg-white border border-slate-200/80 p-3.5 rounded-2xl max-w-[85%] text-xs text-slate-700 leading-relaxed"></div>
              </div>
            \`;
          }
          chatBox.appendChild(div);
          chatBox.scrollTop = chatBox.scrollHeight;
          return role === 'user' ? div.querySelector('div') : div.querySelector('.content-container');
        }

        function renderMarkdown(element, text) {
          if (window.marked && typeof window.marked.parse === 'function') {
            element.innerHTML = window.marked.parse(text);
          } else {
            element.textContent = text;
          }
        }

        async function handleSend() {
          const msg = userInput.value.trim();
          if(!msg) return;

          const userBubble = appendContainer('user');
          userBubble.textContent = msg;
          userInput.value = '';

          const responseBubble = appendContainer('assistant');
          responseBubble.textContent = 'Thinking...';

          try {
            const res = await fetch('/api/chat', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ message: msg, history: history })
            });

            if (!res.ok) {
              const errorText = await res.text();
              let errorMsg = 'Server error';
              try {
                const parsedError = JSON.parse(errorText);
                errorMsg = parsedError.error || errorText;
                if (parsedError.cause) errorMsg += ' (' + parsedError.cause + ')';
              } catch (e) {
                errorMsg = errorText || "Status code " + res.status;
              }
              throw new Error(errorMsg);
            }

            responseBubble.textContent = ''; // Clear the loader text

            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let fullText = '';
            let buffer = '';

            while (true) {
              const { done, value } = await reader.read();
              if (done) break;

              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\\n');
              // Save the last partial line (which may not be complete yet) back to the buffer
              buffer = lines.pop() || '';

              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                if (trimmed.startsWith('data:')) {
                  const dataContent = trimmed.substring(5).trim();
                  if (dataContent === '[DONE]') continue;
                  try {
                    const parsed = JSON.parse(dataContent);
                    const content = parsed.choices[0]?.delta?.content || '';
                    fullText += content;
                    renderMarkdown(responseBubble, fullText);
                    chatBox.scrollTop = chatBox.scrollHeight;
                  } catch (err) {}
                } else {
                  try {
                    const parsed = JSON.parse(trimmed);
                    const content = parsed.choices[0]?.message?.content || parsed.choices[0]?.delta?.content || '';
                    if (content) {
                      fullText += content;
                      renderMarkdown(responseBubble, fullText);
                      chatBox.scrollTop = chatBox.scrollHeight;
                    }
                  } catch (err) {}
                }
              }
            }

            // Parse any remaining content in buffer if exists
            if (buffer.trim()) {
              const trimmed = buffer.trim();
              if (trimmed.startsWith('data:')) {
                const dataContent = trimmed.substring(5).trim();
                if (dataContent !== '[DONE]') {
                  try {
                    const parsed = JSON.parse(dataContent);
                    const content = parsed.choices[0]?.delta?.content || '';
                    fullText += content;
                    renderMarkdown(responseBubble, fullText);
                    chatBox.scrollTop = chatBox.scrollHeight;
                  } catch (err) {}
                }
              } else {
                try {
                  const parsed = JSON.parse(trimmed);
                  const content = parsed.choices[0]?.message?.content || parsed.choices[0]?.delta?.content || '';
                  if (content) {
                    fullText += content;
                    renderMarkdown(responseBubble, fullText);
                    chatBox.scrollTop = chatBox.scrollHeight;
                  }
                } catch (err) {}
              }
            }

            history.push({ role: 'user', content: msg }, { role: 'assistant', content: fullText });
          } catch(e) {
            responseBubble.textContent = '❌ ' + e.message;
            responseBubble.classList.add('text-rose-600', 'font-medium');
          }
        }

        sendBtn.addEventListener('click', handleSend);
        resetBtn.addEventListener('click', resetChat);
        userInput.addEventListener('keypress', (e) => { if(e.key === 'Enter') handleSend(); });
      </script>
    </body>
    </html>
  `);
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`🚀 Chat app streaming on port ${PORT}`);
});