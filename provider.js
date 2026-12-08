const CryptoUtil = {
    async getCryptoKey() {
        const secret = "AI_WRAPPER_SECURE_SALT_2026";
        const enc = new TextEncoder();
        const keyMaterial = await window.crypto.subtle.importKey(
            "raw",
            enc.encode(secret),
            { name: "PBKDF2" },
            false,
            ["deriveKey"],
        );
        return window.crypto.subtle.deriveKey(
            {
                name: "PBKDF2",
                salt: enc.encode("static_salt_ai_wrapper"),
                iterations: 100000,
                hash: "SHA-256",
            },
            keyMaterial,
            { name: "AES-GCM", length: 256 },
            false,
            ["encrypt", "decrypt"],
        );
    },

    async encrypt(plaintext) {
        if (!plaintext) return "";
        try {
            const key = await this.getCryptoKey();
            const iv = window.crypto.getRandomValues(new Uint8Array(12));
            const encoded = new TextEncoder().encode(plaintext);
            const ciphertext = await window.crypto.subtle.encrypt(
                { name: "AES-GCM", iv },
                key,
                encoded,
            );
            const combined = new Uint8Array(iv.length + ciphertext.byteLength);
            combined.set(iv, 0);
            combined.set(new Uint8Array(ciphertext), iv.length);
            return btoa(String.fromCharCode(...combined));
        } catch (e) {
            console.error("Encryption error:", e);
            return plaintext;
        }
    },

    async decrypt(cipherText) {
        if (!cipherText) return "";
        try {
            const raw = atob(cipherText);
            const combined = new Uint8Array(raw.length);
            for (let i = 0; i < raw.length; i++) {
                combined[i] = raw.charCodeAt(i);
            }
            const iv = combined.slice(0, 12);
            const data = combined.slice(12);
            const key = await this.getCryptoKey();
            const decrypted = await window.crypto.subtle.decrypt(
                { name: "AES-GCM", iv },
                key,
                data,
            );
            return new TextDecoder().decode(decrypted);
        } catch (e) {
            return cipherText;
        }
    },
};

const PuterSDKBridge = {
    isLoaded: false,

    async init() {
        if (this.isLoaded && window.puter) return true;

        if (document.querySelector('script[src*="js.puter.com"]')) {
            return new Promise((resolve, reject) => {
                let attempts = 0;
                const checkInterval = setInterval(() => {
                    attempts++;
                    if (window.puter) {
                        clearInterval(checkInterval);
                        this.isLoaded = true;
                        resolve(true);
                    } else if (attempts > 20) {
                        clearInterval(checkInterval);
                        reject(
                            new Error(
                                "Timeout waiting for Puter.js initialization.",
                            ),
                        );
                    }
                }, 100);
            });
        }

        return new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = "https://js.puter.com/v2/";
            script.async = true;
            script.onload = () => {
                this.isLoaded = true;
                resolve(true);
            };
            script.onerror = () =>
                reject(
                    new Error(
                        "Failed to load Puter.js script. Are you running this inside Puter?",
                    ),
                );
            document.head.appendChild(script);
        });
    },


    async chatCompletion(model, messages, options = {}) {
        await this.init();
        if (!window.puter || !window.puter.ai) {
            throw new Error("Puter AI interface is not available.");
        }

        const prompt = messages
            .map((m) => `${m.role}: ${m.content}`)
            .join("\n");

        if (options.stream) {
            return await window.puter.ai.chat(prompt, { model, stream: true });
        } else {
            const response = await window.puter.ai.chat(prompt, { model });
            return {
                choices: [
                    { message: { role: "assistant", content: response } },
                ],
            };
        }
    },
};

const PROVIDER_PRESETS = {
    openai: {
        name: "OpenAI",
        baseUrl: "https://api.openai.com/v1",
        protocol: "openai",
        models: ["gpt-4o", "gpt-4o-mini", "gpt-4-turbo", "o1", "o3-mini"],
    },
    anthropic: {
        name: "Anthropic",
        baseUrl: "https://api.anthropic.com/v1",
        protocol: "anthropic",
        models: ["claude-3-7-sonnet", "claude-3-5-haiku", "claude-3-opus"],
    },
    google: {
        name: "Google AI",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        protocol: "google",
        models: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash"],
    },
    puter: {
        name: "puter.js",
        protocol: "openai",
        baseUrl: "https://api.puter.com/v1",
        models: [
            "gpt-4o",
            "claude-3-7-sonnet",
            "gemini-2.5-flash",
            "deepseek-r1",
        ],
    },
    google_ai_oauth: {
        name: "Google AI",
        protocol: "openai",
        baseUrl: "https://generativelanguage.googleapis.com",
        models: ["gemini-2.5-pro", "gemini-2.5-flash"],
    },
    openrouter: {
        name: "OpenRouter",
        protocol: "openai",
        baseUrl: "https://openrouter.ai/api/v1",
        models: [
            "openrouter/auto",
            "anthropic/claude-3.7-sonnet",
            "deepseek/deepseek-r1",
        ],
    },
    glama: {
        name: "Glama",
        protocol: "openai",
        baseUrl: "https://glama.ai/api/v1",
        models: ["glama/default", "anthropic/claude-3.5-sonnet"],
    },
    grok: {
        name: "Grok",
        protocol: "openai",
        baseUrl: "https://api.x.ai/v1",
        models: ["grok-2", "grok-vision-beta"],
    },
    huggingface: {
        name: "Huggingface",
        protocol: "openai",
        baseUrl: "https://api-inference.huggingface.co/v1",
        models: [
            "meta-llama/Llama-3.3-70B-Instruct",
            "mistralai/Mistral-7B-Instruct-v0.3",
        ],
    },
    ollama: {
        name: "Ollama",
        protocol: "openai",
        baseUrl: "http://localhost:11434/v1",
        models: ["llama3.3", "deepseek-r1:8b", "mistral", "qwen2.5"],
    },
};

function normalizeBaseUrl(url) {
    if (!url) return "https://api.openai.com/v1";
    return url.trim().replace(/\/+$/, "");
}

async function loadProviders() {
    let rawProviders = null;
    try {
        const encData = localStorage.getItem("ai_providers_enc");
        if (encData) rawProviders = JSON.parse(encData);
    } catch (e) {
        console.warn("Failed to parse providers from localStorage:", e);
    }

    if (rawProviders && Array.isArray(rawProviders) && rawProviders.length > 0) {
        state.providers = await Promise.all(
            rawProviders.map(async (p) => ({
                ...p,
                protocol: p.protocol || "openai",
                baseUrl: normalizeBaseUrl(p.baseUrl),
                apiKey: await CryptoUtil.decrypt(p.apiKey),
            })),
        );
    } else {
        const legacyKey = localStorage.getItem("ai_api_key") || "";
        const legacyBaseUrl = normalizeBaseUrl(
            localStorage.getItem("ai_base_url") || "https://api.openai.com/v1",
        );
        state.providers = [
            {
                id: "prov_default",
                name: "OpenAI",
                protocol: "openai",
                baseUrl: legacyBaseUrl,
                apiKey: legacyKey,
            },
        ];
    }

    if (
        !state.currentProviderId ||
        !state.providers.some((p) => p.id === state.currentProviderId)
    ) {
        state.currentProviderId = state.providers[0]?.id || "prov_default";
    }
}

async function saveProvidersToStorage() {
    const encryptedProviders = await Promise.all(
        state.providers.map(async (p) => ({
            ...p,
            protocol: p.protocol || "openai",
            baseUrl: normalizeBaseUrl(p.baseUrl),
            apiKey: await CryptoUtil.encrypt(p.apiKey),
        })),
    );
    localStorage.setItem(
        "ai_providers_enc",
        JSON.stringify(encryptedProviders),
    );
}

function getActiveProvider() {
    const found = state.providers.find((p) => p.id === state.currentProviderId);
    return (
        found ||
        state.providers[0] || {
            id: "prov_default",
            name: "OpenAI",
            protocol: "openai",
            baseUrl: "https://api.openai.com/v1",
            apiKey: "",
        }
    );
}

function prepareLLMRequest(provider, model, messages, tools, stream = false, maxTokens = 4096) {
    const proto = (provider.protocol || "openai").toLowerCase();
    const base = normalizeBaseUrl(provider.baseUrl);
    const systemMsg = messages.find(m => m.role === "system")?.content || "";
    const nonSystem = messages.filter(m => m.role !== "system");

    if (proto === "anthropic" || proto === "anthropic_direct") {
        const url = `${base}/messages`;
        const headers = {
            "Content-Type": "application/json",
            "x-api-key": provider.apiKey,
            "anthropic-version": "2023-06-01",
            "anthropic-dangerous-direct-browser-access": "true"
        };
        const body = {
            model: model,
            max_tokens: maxTokens,
            ...(systemMsg ? { system: systemMsg } : {}),
            messages: nonSystem.map(m => {
                const contentBlocks = [];
                const rawContent = m.content;
                if (typeof rawContent === "string") {
                    contentBlocks.push({ type: "text", text: rawContent });
                } else if (Array.isArray(rawContent)) {
                    rawContent.forEach(item => {
                        if (item.type === "text") {
                            contentBlocks.push({ type: "text", text: item.text });
                        } else if (item.type === "image_url") {
                            const urlStr = item.image_url?.url || "";
                            if (urlStr.startsWith("data:")) {
                                const parts = urlStr.split(",");
                                const mimeMatch = parts[0].match(/:(.*?);/);
                                const mimeType = mimeMatch ? mimeMatch[1] : "image/png";
                                const base64Data = parts[1] || "";
                                contentBlocks.push({
                                    type: "image",
                                    source: {
                                        type: "base64",
                                        media_type: mimeType,
                                        data: base64Data
                                    }
                                });
                            }
                        } else if (item.type === "document") {
                            contentBlocks.push(item);
                        }
                    });
                }
                if (m.attachments && Array.isArray(m.attachments)) {
                    m.attachments.forEach(f => {
                        if (f.isImage && f.dataUrl) {
                            const parts = f.dataUrl.split(",");
                            const mimeMatch = parts[0].match(/:(.*?);/);
                            const mimeType = mimeMatch ? mimeMatch[1] : "image/png";
                            const base64Data = parts[1] || "";
                            contentBlocks.push({
                                type: "image",
                                source: {
                                    type: "base64",
                                    media_type: mimeType,
                                    data: base64Data
                                }
                            });
                        } else {
                            const textContent = f.content || "";
                            let base64Data = "";
                            try {
                                base64Data = btoa(unescape(encodeURIComponent(textContent)));
                            } catch (err) {
                                const bytes = new TextEncoder().encode(textContent);
                                let binary = "";
                                for (let i = 0; i < bytes.byteLength; i++) {
                                    binary += String.fromCharCode(bytes[i]);
                                }
                                base64Data = btoa(binary);
                            }
                            contentBlocks.push({
                                type: "document",
                                source: {
                                    type: "base64",
                                    media_type: f.type || "text/plain",
                                    data: base64Data
                                },
                                title: f.name || "file"
                            });
                        }
                    });
                }
                if (contentBlocks.length === 0) {
                    contentBlocks.push({ type: "text", text: "" });
                }
                return {
                    role: m.role,
                    content: contentBlocks
                };
            }),
            ...(tools && tools.length > 0 ? {
                tools: tools.map(t => ({
                    name: t.function?.name || t.name,
                    description: t.function?.description || t.description || "",
                    input_schema: t.function?.parameters || t.input_schema || { type: "object", properties: {} }
                }))
            } : {}),
            stream: stream
        };
        return { url, headers, body, proto };
    } else if (proto === "google") {
        const url = stream
            ? `${base}/models/${model}:streamGenerateContent?alt=sse&key=${provider.apiKey}`
            : `${base}/models/${model}:generateContent?key=${provider.apiKey}`;
        const headers = {
            "Content-Type": "application/json",
            "x-goog-api-key": provider.apiKey
        };
        const body = {
            ...(systemMsg ? { systemInstruction: { parts: [{ text: systemMsg }] } } : {}),
            contents: nonSystem.map(m => {
                const parts = [];
                const rawContent = m.content;
                if (typeof rawContent === "string") {
                    parts.push({ text: rawContent });
                } else if (Array.isArray(rawContent)) {
                    rawContent.forEach(item => {
                        if (item.type === "text") {
                            parts.push({ text: item.text });
                        } else if (item.type === "image_url") {
                            const urlStr = item.image_url?.url || "";
                            if (urlStr.startsWith("data:")) {
                                const splitParts = urlStr.split(",");
                                const mimeMatch = splitParts[0].match(/:(.*?);/);
                                const mimeType = mimeMatch ? mimeMatch[1] : "image/png";
                                const base64Data = splitParts[1] || "";
                                parts.push({
                                    inlineData: {
                                        mimeType: mimeType,
                                        data: base64Data
                                    }
                                });
                            }
                        }
                    });
                }
                if (m.attachments && Array.isArray(m.attachments)) {
                    m.attachments.forEach(f => {
                        if (f.isImage && f.dataUrl) {
                            const splitParts = f.dataUrl.split(",");
                            const mimeMatch = splitParts[0].match(/:(.*?);/);
                            const mimeType = mimeMatch ? mimeMatch[1] : "image/png";
                            const base64Data = splitParts[1] || "";
                            parts.push({
                                inlineData: {
                                    mimeType: mimeType,
                                    data: base64Data
                                }
                            });
                        } else {
                            const textContent = f.content || "";
                            let base64Data = "";
                            try {
                                base64Data = btoa(unescape(encodeURIComponent(textContent)));
                            } catch (err) {
                                const bytes = new TextEncoder().encode(textContent);
                                let binary = "";
                                for (let i = 0; i < bytes.byteLength; i++) {
                                    binary += String.fromCharCode(bytes[i]);
                                }
                                base64Data = btoa(binary);
                            }
                            parts.push({ text: `File: ${f.name}` });
                            parts.push({
                                inlineData: {
                                    mimeType: f.type || "text/plain",
                                    data: base64Data
                                }
                            });
                        }
                    });
                }
                if (parts.length === 0) {
                    parts.push({ text: "" });
                }
                return {
                    role: m.role === "assistant" ? "model" : "user",
                    parts: parts
                };
            }),
            generationConfig: {
                temperature: 0.7,
                maxOutputTokens: maxTokens
            }
        };
        return { url, headers, body, proto };
    } else {
        const p = (proto || "").toLowerCase();
        let endpoint = "/chat/completions";
        let isCompletions = (p === "openai_completions" || p === "completions");
        let isResponses = (p === "openai_responses" || p === "responses" || p === "reponses" || p === "openai_reponses");

        if (isCompletions) {
            endpoint = "/completions";
        } else if (isResponses) {
            endpoint = p.includes("reponse") && !p.includes("response") ? "/reponses" : "/responses";
        }

        const url = `${base}${endpoint}`;
        const headers = {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${provider.apiKey}`
        };

        if (isCompletions) {
            const prompt = messages.map(m => {
                const content = typeof m.content === 'string' ? m.content : (Array.isArray(m.content) ? m.content.map(c => c.text || '').join('') : '');
                return `${m.role}: ${content}`;
            }).join('\n') + '\nassistant:';
            const body = {
                model: model,
                prompt: prompt,
                stream: stream,
                max_tokens: maxTokens
            };
            return { url, headers, body, proto };
        } else {
            const formattedMessages = messages.map(m => {
                let content = m.content;
                if (m.attachments && Array.isArray(m.attachments) && m.attachments.length > 0) {
                    if (!Array.isArray(content)) {
                        content = content ? [{ type: "text", text: content }] : [];
                    } else {
                        content = [...content];
                    }
                    m.attachments.forEach(f => {
                        if (f.isImage && f.dataUrl) {
                            content.push({
                                type: "image_url",
                                image_url: { url: f.dataUrl }
                            });
                        } else if (f.content) {
                            content.push({
                                type: "text",
                                text: `Attached File (${f.name}):\n${f.content}`
                            });
                        }
                    });
                }
                const msgObj = {
                    role: m.role,
                    content: content
                };
                if (m.tool_calls) {
                    msgObj.tool_calls = m.tool_calls;
                }
                if (m.tool_call_id) {
                    msgObj.tool_call_id = m.tool_call_id;
                }
                if (m.name) {
                    msgObj.name = m.name;
                }
                return msgObj;
            });
            const body = {
                model: model,
                messages: formattedMessages,
                ...(tools && tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
                stream: stream,
                max_tokens: maxTokens
            };
            return { url, headers, body, proto };
        }
    }
}

function parseThinkingTags(rawText) {
    if (!rawText) return { content: "", reasoning: "" };
    let extractedReasoning = [];
    let workingText = rawText;

    const closedRegex = /<(?:think|thought)>([\s\S]*?)<\/(?:think|thought)>|<\|thought\|>([\s\S]*?)<\|\/thought\|>|<(?:think|thought)>([\s\S]*?)<\/(?:think|thought)>/gi;
    workingText = workingText.replace(closedRegex, (match, inner1, inner2, inner3) => {
        extractedReasoning.push(inner1 || inner2 || inner3);
        return "";
    });

    const unclosedRegex = /<(?:think|thought)>([\s\S]*)$/i;
    const unclosedMatch = workingText.match(unclosedRegex);
    if (unclosedMatch) {
        extractedReasoning.push(unclosedMatch[1]);
        workingText = workingText.replace(unclosedRegex, "");
    }

    const unclosedThoughtRegex = /<\|thought\|>([\s\S]*)$/i;
    const unclosedThoughtMatch = workingText.match(unclosedThoughtRegex);
    if (unclosedThoughtMatch) {
        extractedReasoning.push(unclosedThoughtMatch[1]);
        workingText = workingText.replace(unclosedThoughtRegex, "");
    }

    return {
        content: workingText.trim(),
        reasoning: extractedReasoning.join("\n").trim()
    };
}

function parseLLMResponse(data, proto) {
    const p = (proto || "").toLowerCase();
    let raw = "";
    if (p === "anthropic" || p === "anthropic_direct") {
        if (data?.content && Array.isArray(data.content)) {
            raw = data.content.map(c => c.text || "").join("");
        } else {
            raw = data?.completion || "";
        }
    } else if (p === "google") {
        const parts = data?.candidates?.[0]?.content?.parts;
        if (Array.isArray(parts)) {
            raw = parts.map(p => p.text || "").join("");
        } else {
            raw = "";
        }
    } else if (p === "openai_completions" || p === "completions") {
        const choice = data?.choices?.[0];
        raw = choice?.text || choice?.message?.content || data?.content || "";
    } else if (p === "openai_responses" || p === "responses" || p === "reponses" || p === "openai_reponses") {
        raw = data?.response || data?.choices?.[0]?.message?.content || data?.choices?.[0]?.text || data?.content || data?.output || data?.text || "";
    } else {
        const messageObj = data?.choices?.[0]?.message || {};
        raw = messageObj.content || messageObj.reasoning_content || messageObj.reasoning || messageObj.thinking || data?.choices?.[0]?.text || "";
    }
    const parsed = parseThinkingTags(raw);
    return parsed.content;
}

function parseStreamingDelta(json, proto, newAssistantNode) {
    const p = (proto || "").toLowerCase();
    let deltaText = "";
    if (p === "anthropic" || p === "anthropic_direct") {
        if (json.type === "content_block_delta" && json.delta?.text) {
            deltaText = json.delta.text;
        } else if (json.delta?.thinking) {
            newAssistantNode.reasoning_content = (newAssistantNode.reasoning_content || "") + json.delta.thinking;
        }
    } else if (p === "google") {
        const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) {
            deltaText = text;
        }
    } else if (p === "openai_completions" || p === "completions") {
        deltaText = json.choices?.[0]?.text || json.choices?.[0]?.delta?.content || json.content || "";
    } else if (p === "openai_responses" || p === "responses" || p === "reponses" || p === "openai_reponses") {
        deltaText = json.response || json.choices?.[0]?.delta?.content || json.choices?.[0]?.text || json.content || json.output || json.delta?.text || "";
    } else {
        const delta = json.choices?.[0]?.delta || {};
        if (delta.tool_calls) {
            for (const tc of delta.tool_calls) {
                if (!newAssistantNode.tool_calls) newAssistantNode.tool_calls = [];
                const idx = tc.index !== undefined ? tc.index : 0;
                if (!newAssistantNode.tool_calls[idx]) {
                    newAssistantNode.tool_calls[idx] = {
                        id: tc.id || `call_${Math.random().toString(36).substring(2, 11)}`,
                        type: "function",
                        function: { name: "", arguments: "" }
                    };
                }
                if (tc.id) newAssistantNode.tool_calls[idx].id = tc.id;
                if (!newAssistantNode.tool_calls[idx].id) {
                    newAssistantNode.tool_calls[idx].id = `call_${Math.random().toString(36).substring(2, 11)}`;
                }
                if (tc.function?.name) newAssistantNode.tool_calls[idx].function.name += tc.function.name;
                if (tc.function?.arguments) newAssistantNode.tool_calls[idx].function.arguments += tc.function.arguments;
            }
        }
        if (delta.reasoning_content || delta.reasoning || delta.thinking) {
            newAssistantNode.reasoning_content = (newAssistantNode.reasoning_content || "") + (delta.reasoning_content || delta.reasoning || delta.thinking);
            scheduleChatRender();
        }
        deltaText = delta.content || "";
    }

    if (deltaText) {
        const inThinking = !!newAssistantNode._inThinking;
        const thinkBuffer = newAssistantNode._thinkBuffer || "";

        let remaining = deltaText;
        let currentInThinking = inThinking;
        let currentBuffer = thinkBuffer;

        const openTags = ["##", "<|thought|>"];
        const closeTags = ["###", "<|/thought|>"];

        while (remaining) {
            if (currentInThinking) {
                let foundClose = -1;
                let foundCloseTag = "";
                for (let i = 0; i < closeTags.length; i++) {
                    const idx = remaining.indexOf(closeTags[i]);
                    if (idx !== -1 && (foundClose === -1 || idx < foundClose)) {
                        foundClose = idx;
                        foundCloseTag = closeTags[i];
                    }
                }
                if (foundClose !== -1) {
                    currentBuffer += remaining.substring(0, foundClose);
                    if (currentBuffer.trim()) {
                        newAssistantNode.reasoning_content = (newAssistantNode.reasoning_content || "") + (newAssistantNode.reasoning_content ? "\n" : "") + currentBuffer.trim();
                    }
                    currentBuffer = "";
                    currentInThinking = false;
                    remaining = remaining.substring(foundClose + foundCloseTag.length);
                } else {
                    currentBuffer += remaining;
                    remaining = "";
                }
            } else {
                let foundOpen = -1;
                let foundOpenTag = "";
                for (let i = 0; i < openTags.length; i++) {
                    const idx = remaining.indexOf(openTags[i]);
                    if (idx !== -1 && (foundOpen === -1 || idx < foundOpen)) {
                        foundOpen = idx;
                        foundOpenTag = openTags[i];
                    }
                }
                if (foundOpen !== -1) {
                    const beforeOpen = remaining.substring(0, foundOpen);
                    if (beforeOpen) {
                        newAssistantNode.content = (newAssistantNode.content || "") + beforeOpen;
                    }
                    const afterOpen = remaining.substring(foundOpen + foundOpenTag.length);

                    const openIdx = openTags.indexOf(foundOpenTag);
                    const closeTag = closeTags[openIdx];
                    const closeIdx = afterOpen.indexOf(closeTag);
                    if (closeIdx !== -1) {
                        const thinking = afterOpen.substring(0, closeIdx);
                        if (thinking.trim()) {
                            newAssistantNode.reasoning_content = (newAssistantNode.reasoning_content || "") + (newAssistantNode.reasoning_content ? "\n" : "") + thinking.trim();
                        }
                        const afterClose = afterOpen.substring(closeIdx + closeTag.length);
                        remaining = afterClose ? afterClose : "";
                    } else {
                        currentBuffer = afterOpen;
                        currentInThinking = true;
                        remaining = "";
                    }
                } else {
                    newAssistantNode.content = (newAssistantNode.content || "") + remaining;
                    remaining = "";
                }
            }
        }

        newAssistantNode._inThinking = currentInThinking;
        newAssistantNode._thinkBuffer = currentBuffer;
        scheduleChatRender();
    }

    if (newAssistantNode._rawContent) {
        delete newAssistantNode._rawContent;
    }
}

function providerList() {
    if (typeof state === 'undefined' || !state.providers) return [];
    return state.providers.map(p => ({
        id: p.id,
        name: p.name,
        protocol: p.protocol || "openai",
        baseUrl: p.baseUrl || "",
        models: (state.providerModels && state.providerModels[p.id]) || PROVIDER_PRESETS[p.id]?.models || p.models || []
    }));
}

function modelList(providerQuery) {
    if (typeof state === 'undefined') return [];
    if (providerQuery) {
        const q = String(providerQuery).toLowerCase();
        const prov = state.providers?.find(p => p.id.toLowerCase() === q || p.name.toLowerCase() === q);
        const pid = prov ? prov.id : providerQuery;
        if (state.providerModels && state.providerModels[pid]) return state.providerModels[pid];
        if (PROVIDER_PRESETS[pid]?.models) return PROVIDER_PRESETS[pid].models;
        if (prov?.models) return prov.models;
        const matchProv = state.providers?.find(p => p.name.toLowerCase().includes(q));
        if (matchProv && state.providerModels && state.providerModels[matchProv.id]) return state.providerModels[matchProv.id];
        if (matchProv && PROVIDER_PRESETS[matchProv.id]?.models) return PROVIDER_PRESETS[matchProv.id].models;
        return [];
    }
    let allModels = [];
    if (state.providers) {
        state.providers.forEach(p => {
            const models = (state.providerModels && state.providerModels[p.id]) || PROVIDER_PRESETS[p.id]?.models || p.models || ["gpt-4o", "gpt-4o-mini"];
            if (Array.isArray(models)) {
                allModels.push(...models);
            }
        });
    }
    return [...new Set(allModels)];
}

window.providerList = providerList;
window.modelList = modelList;
