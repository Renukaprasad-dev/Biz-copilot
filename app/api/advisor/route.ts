import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  generateTextStream,
  generateText,
  isQuotaExceededError,
  GeminiKeyMissingError,
  GeminiQuotaExceededError,
  getGeminiModel,
  sanitizeErrorMessage,
} from '@/lib/ai/gemini';
import { checkRateLimit } from '@/lib/ai/rate-limit';

// Node.js runtime required for SDK operations
export const runtime = 'nodejs';
// maxDuration in seconds (plan limits may apply: Hobby limit is 10s-60s depending on plan)
export const maxDuration = 60;

const AdvisorPayloadSchema = z.object({
  question: z.string().min(1, 'Question cannot be empty'),
  language: z.enum(['en', 'kn', 'hi']).default('en'),
  stream: z.boolean().default(true),
  metrics: z.object({
    storeName: z.string().optional(),
    categoryName: z.string().optional(),
    topSellers: z.array(
      z.object({
        name: z.string(),
        unitsSold: z.number(),
        revenue: z.number(),
      })
    ).default([]),
    lowStock: z.array(
      z.object({
        name: z.string(),
        daysOfStockLeft: z.number(),
        supplierLeadDays: z.number(),
        recommendedReorder: z.number(),
        stockOnHand: z.number().optional(),
      })
    ).default([]),
    weeklySalesTrend: z.array(
      z.object({
        date: z.string(),
        revenue: z.number(),
        units: z.number(),
      })
    ).default([]),
    upcomingFestivals: z.array(
      z.object({
        name: z.string(),
        daysAway: z.number(),
        tip: z.string().optional(),
      })
    ).default([]),
    deadStock: z.array(
      z.object({
        name: z.string(),
        stockOnHand: z.number(),
        lockedCost: z.number(),
      })
    ).optional(),
    totalRevenue: z.number().optional(),
    revenueChangePct: z.number().optional(),
  }),
});

export type AdvisorPayload = z.infer<typeof AdvisorPayloadSchema>;

/**
 * Builds deterministic fallback advice when Gemini is not configured or offline.
 */
function buildDeterministicAdvice(payload: AdvisorPayload): string {
  const { language, metrics } = payload;
  const store = metrics.storeName || 'Shop';

  if (language === 'kn') {
    const lines = [`**${store} - à²‡à²‚à²¦à²¿à²¨ à²µà³à²¯à²¾à²ªà²¾à²° à²¸à²²à²¹à³†:**\n`];
    if (metrics.lowStock.length > 0) {
      lines.push('ðŸš¨ **à²¤à³à²°à³à²¤à³ à²°à³€à²†à²°à³à²¡à²°à³ à²…à²—à²¤à³à²¯à²µà²¿à²°à³à²µ à²¸à²°à²•à³à²—à²³à³:**');
      for (const item of metrics.lowStock.slice(0, 3)) {
        lines.push(`â€¢ **${item.name}**: à²•à³‡à²µà²² ~${item.daysOfStockLeft} à²¦à²¿à²¨à²—à²³ à²¦à²¾à²¸à³à²¤à²¾à²¨à³ à²‰à²³à²¿à²¦à²¿à²¦à³†. à²‡à²‚à²¦à³‡ **${item.recommendedReorder} à²¯à³‚à²¨à²¿à²Ÿà³** à²†à²°à³à²¡à²°à³ à²®à²¾à²¡à²¿.`);
      }
    }
    if (metrics.topSellers.length > 0) {
      lines.push('\nâ­ **à²¹à³†à²šà³à²šà³ à²®à²¾à²°à²¾à²Ÿà²µà²¾à²¦ à²¸à²°à²•à³à²—à²³à³:**');
      for (const item of metrics.topSellers.slice(0, 3)) {
        lines.push(`â€¢ **${item.name}**: ${item.unitsSold} à²¯à³‚à²¨à²¿à²Ÿà³â€Œà²—à²³à³ à²®à²¾à²°à²¾à²Ÿ (â‚¹${item.revenue.toLocaleString('en-IN')})`);
      }
    }
    if (metrics.upcomingFestivals.length > 0) {
      const f = metrics.upcomingFestivals[0];
      lines.push(`\nðŸŽ‰ **à²®à³à²‚à²¦à²¿à²¨ à²¹à²¬à³à²¬:** ${f.name} à²‡à²¨à³à²¨à²¿à²·à³à²Ÿà³ ${f.daysAway} à²¦à²¿à²¨à²—à²³à²²à³à²²à²¿à²¦à³†. ${f.tip || 'à²¦à²¾à²¸à³à²¤à²¾à²¨à³ à²®à³Šà²¦à²²à³‡ à²¸à²¿à²¦à³à²§à²µà²¾à²—à²¿à²°à²²à²¿.'}`);
    }
    lines.push('\n*à²Žà²²à³à²²à²¾ à²²à³†à²•à³à²•à²¾à²šà²¾à²°à²—à²³à³ à²¨à²¿à²®à³à²® à²¸à²¾à²§à²¨à²¦à²²à³à²²à²¿à²°à³à²µ à²®à²¾à²°à²¾à²Ÿ à²®à²¾à²¹à²¿à²¤à²¿à²¯à²¿à²‚à²¦ à²¨à³‡à²°à²µà²¾à²—à²¿ à²²à³†à²•à³à²•à²¹à²¾à²•à²²à²¾à²—à²¿à²¦à³†.*');
    return lines.join('\n');
  }

  if (language === 'hi') {
    const lines = [`**${store} - à¤†à¤œ à¤•à¥€ à¤µà¥à¤¯à¤¾à¤ªà¤¾à¤°à¤¿à¤• à¤¸à¤²à¤¾à¤¹:**\n`];
    if (metrics.lowStock.length > 0) {
      lines.push('ðŸš¨ **à¤¤à¥à¤°à¤‚à¤¤ à¤°à¥€à¤‘à¤°à¥à¤¡à¤° à¤•à¤°à¤¨à¥‡ à¤¯à¥‹à¤—à¥à¤¯ à¤¸à¤¾à¤®à¤¾à¤¨:**');
      for (const item of metrics.lowStock.slice(0, 3)) {
        lines.push(`â€¢ **${item.name}**: à¤•à¥‡à¤µà¤² ~${item.daysOfStockLeft} à¤¦à¤¿à¤¨ à¤•à¤¾ à¤¸à¥à¤Ÿà¥‰à¤• à¤¬à¤šà¤¾ à¤¹à¥ˆà¥¤ à¤†à¤œ à¤¹à¥€ **${item.recommendedReorder} à¤¯à¥‚à¤¨à¤¿à¤Ÿà¥à¤¸** à¤•à¤¾ à¤‘à¤°à¥à¤¡à¤° à¤¦à¥‡à¤‚à¥¤`);
      }
    }
    if (metrics.topSellers.length > 0) {
      lines.push('\nâ­ **à¤¸à¤¬à¤¸à¥‡ à¤œà¥à¤¯à¤¾à¤¦à¤¾ à¤¬à¤¿à¤•à¤¨à¥‡ à¤µà¤¾à¤²à¤¾ à¤¸à¤¾à¤®à¤¾à¤¨:**');
      for (const item of metrics.topSellers.slice(0, 3)) {
        lines.push(`â€¢ **${item.name}**: ${item.unitsSold} à¤¯à¥‚à¤¨à¤¿à¤Ÿà¥à¤¸ à¤¬à¤¿à¤•à¥€à¤‚ (â‚¹${item.revenue.toLocaleString('en-IN')})`);
      }
    }
    if (metrics.upcomingFestivals.length > 0) {
      const f = metrics.upcomingFestivals[0];
      lines.push(`\nðŸŽ‰ **à¤†à¤—à¤¾à¤®à¥€ à¤¤à¥à¤¯à¥‹à¤¹à¤¾à¤°:** ${f.name} à¤†à¤¨à¥‡ à¤®à¥‡à¤‚ ${f.daysAway} à¤¦à¤¿à¤¨ à¤¬à¤¾à¤•à¥€ à¤¹à¥ˆà¤‚à¥¤ ${f.tip || 'à¤¸à¤ªà¥à¤²à¤¾à¤ˆ à¤¸à¤®à¤¯ à¤ªà¤° à¤®à¤‚à¤—à¤¾à¤à¤‚à¥¤'}`);
    }
    lines.push('\n*à¤¸à¤­à¥€ à¤†à¤‚à¤•à¤¡à¤¼à¥‡ à¤†à¤ªà¤•à¥€ à¤¦à¥à¤•à¤¾à¤¨ à¤•à¥‡ à¤µà¤¾à¤¸à¥à¤¤à¤µà¤¿à¤• à¤°à¤¿à¤•à¥‰à¤°à¥à¤¡ à¤ªà¤° à¤†à¤§à¤¾à¤°à¤¿à¤¤ à¤¹à¥ˆà¤‚à¥¤*');
    return lines.join('\n');
  }

  // English fallback
  const lines = [`**${store} - Action Advice for Today:**\n`];
  if (metrics.lowStock.length > 0) {
    lines.push('ðŸš¨ **Urgent Stock Replenishment:**');
    for (const item of metrics.lowStock.slice(0, 3)) {
      lines.push(`â€¢ **${item.name}**: ~${item.daysOfStockLeft} days cover left (Lead time: ${item.supplierLeadDays}d). Reorder **${item.recommendedReorder} units** today.`);
    }
  }
  if (metrics.topSellers.length > 0) {
    lines.push('\nâ­ **Top Selling Products:**');
    for (const item of metrics.topSellers.slice(0, 3)) {
      lines.push(`â€¢ **${item.name}**: ${item.unitsSold} units sold (â‚¹${item.revenue.toLocaleString('en-IN')})`);
    }
  }
  if (metrics.upcomingFestivals.length > 0) {
    const f = metrics.upcomingFestivals[0];
    lines.push(`\nðŸŽ‰ **Upcoming Peak/Festival:** ${f.name} in ${f.daysAway} days. ${f.tip || 'Order inventory ahead to avoid supplier rush.'}`);
  }
  lines.push('\n*Facts First: All numbers deterministically computed from your store records.*');
  return lines.join('\n');
}

export async function POST(req: NextRequest) {
  try {
    // 1. Rate Limiting (10 requests/minute per IP)
    const rateLimit = await checkRateLimit(req, 10, 60);
    if (!rateLimit.success) {
      return NextResponse.json(
        {
          success: false,
          error: 'Rate limit reached (10 requests/min). Please wait a moment before asking again.',
          errorCode: 'RATE_LIMIT_EXCEEDED',
        },
        { status: 429 }
      );
    }

    // 2. Validate request JSON
    const json = await req.json();
    const parseResult = AdvisorPayloadSchema.safeParse(json);
    if (!parseResult.success) {
      return NextResponse.json(
        {
          success: false,
          error: 'Invalid advisor payload: ' + parseResult.error.issues.map((i) => i.message).join(', '),
          errorCode: 'INVALID_INPUT',
        },
        { status: 400 }
      );
    }

    const { question, language, metrics, stream = true } = parseResult.data;

    // 3. Build system instruction and contextual user prompt
    const langLabel =
      language === 'kn' ? 'Kannada (à²•à²¨à³à²¨à²¡)' : language === 'hi' ? 'Hindi (à¤¹à¤¿à¤¨à¥à¤¦à¥€)' : 'English';

    const systemInstruction = `You are BizCopilot, an expert and practical AI sales and inventory advisor for small shop owners in India.
CRITICAL OPERATING RULES:
1. FACTS FIRST: Rely ONLY on the numbers provided in the context below. Never invent or hallucinate any numbers, product names, or financial figures.
2. User Language: You must answer in ${langLabel}.
3. Plain-spoken & Actionable: Keep responses short, direct, and focused on today's actions. Never use confusing corporate jargon.
4. What to Do: Suggest exact reorder quantities, identify what stock is locked or at risk of stocking out, and how to prepare for upcoming festivals.
5. If the user asks general questions outside their store data, politely remind them you advise on their verified store facts.`;

    const userPrompt = `STORE SUMMARY FACTS:
- Business: ${metrics.storeName || 'Shop'} (${metrics.categoryName || 'General Store'})
${metrics.totalRevenue !== undefined ? `- Total Revenue: â‚¹${metrics.totalRevenue.toLocaleString('en-IN')} (${metrics.revenueChangePct !== undefined && metrics.revenueChangePct >= 0 ? '+' : ''}${metrics.revenueChangePct ?? 0}% vs previous period)` : ''}

TOP SELLING PRODUCTS:
${
  metrics.topSellers.length > 0
    ? metrics.topSellers.map((s) => `â€¢ ${s.name}: ${s.unitsSold} units (â‚¹${s.revenue.toLocaleString('en-IN')})`).join('\n')
    : 'No top seller data available.'
}

STOCKOUT RISKS & LOW STOCK (REORDER TODAY):
${
  metrics.lowStock.length > 0
    ? metrics.lowStock.map((l) => `â€¢ ${l.name}: ~${l.daysOfStockLeft} days cover left (Supplier takes ${l.supplierLeadDays} days). Reorder: ${l.recommendedReorder} units.`).join('\n')
    : 'All stock levels healthy.'
}

WEEKLY SALES TREND:
${
  metrics.weeklySalesTrend.length > 0
    ? metrics.weeklySalesTrend.map((t) => `â€¢ ${t.date}: â‚¹${t.revenue.toLocaleString('en-IN')} (${t.units} units)`).join('\n')
    : 'No weekly trend data available.'
}

UPCOMING FESTIVALS & PEAKS:
${
  metrics.upcomingFestivals.length > 0
    ? metrics.upcomingFestivals.map((f) => `â€¢ ${f.name}: in ${f.daysAway} days.${f.tip ? ` Tip: ${f.tip}` : ''}`).join('\n')
    : 'No major festivals in the next 30 days.'
}

${
  metrics.deadStock && metrics.deadStock.length > 0
    ? `DEAD STOCK (UNSOLD ITEMS):\n` +
      metrics.deadStock.map((d) => `â€¢ ${d.name}: ${d.stockOnHand} unsold units (â‚¹${d.lockedCost.toLocaleString('en-IN')} locked cost)`).join('\n')
    : ''
}

USER QUESTION:
${question}`;

    // 4. If streaming is requested and Gemini is configured
    if (stream) {
      try {
        const textStream = generateTextStream(userPrompt, {
          model: getGeminiModel(),
          systemInstruction,
          temperature: 0.2,
          timeoutMs: 50000,
        });

        const encoder = new TextEncoder();
        const readable = new ReadableStream({
          async start(controller) {
            try {
              for await (const chunk of textStream) {
                controller.enqueue(encoder.encode(chunk));
              }
              controller.close();
            } catch (streamErr) {
              const sanitizedMsg = sanitizeErrorMessage(streamErr);
              console.error('[Advisor] Stream generation error:', sanitizedMsg);

              if (isQuotaExceededError(streamErr) || streamErr instanceof GeminiQuotaExceededError) {
                controller.enqueue(
                  encoder.encode(
                    '\n\n[QUOTA_EXCEEDED: Daily AI quota reached. Showing rule-based advice.]\n\n' +
                      buildDeterministicAdvice(parseResult.data)
                  )
                );
              } else if (streamErr instanceof GeminiKeyMissingError) {
                controller.enqueue(
                  encoder.encode(
                    '\n\n[OFFLINE_MODE: API key not set. Showing rule-based advice.]\n\n' +
                      buildDeterministicAdvice(parseResult.data)
                  )
                );
              } else {
                controller.enqueue(
                  encoder.encode(
                    '\n\n[AI_ERROR: ' +
                      (sanitizedMsg.length > 120 ? sanitizedMsg.slice(0, 120) + '...' : sanitizedMsg) +
                      '. Showing verified store advice.]\n\n' +
                      buildDeterministicAdvice(parseResult.data)
                  )
                );
              }
              controller.close();
            }
          },
        });

        return new Response(readable, {
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'X-Advisor-Model': getGeminiModel(),
          },
        });
      } catch (streamInitErr) {
        console.error('[Advisor] Stream init error:', sanitizeErrorMessage(streamInitErr));
        if (
          streamInitErr instanceof GeminiKeyMissingError ||
          isQuotaExceededError(streamInitErr) ||
          streamInitErr instanceof GeminiQuotaExceededError
        ) {
          return new Response(buildDeterministicAdvice(parseResult.data), {
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'X-Advisor-Mode': 'deterministic',
            },
          });
        }
        throw streamInitErr;
      }
    }

    // 5. Non-streaming fallback
    try {
      const text = await generateText(userPrompt, {
        model: getGeminiModel(),
        systemInstruction,
        temperature: 0.2,
      });

      return NextResponse.json({
        success: true,
        advice: text,
        mode: 'ai-enhanced',
        model: getGeminiModel(),
      });
    } catch (nonStreamErr) {
      const sanitized = sanitizeErrorMessage(nonStreamErr);
      console.warn('[Advisor] Non-streaming error, evaluating fallback:', sanitized);
      if (
        nonStreamErr instanceof GeminiKeyMissingError ||
        isQuotaExceededError(nonStreamErr) ||
        nonStreamErr instanceof GeminiQuotaExceededError
      ) {
        return NextResponse.json({
          success: true,
          advice: buildDeterministicAdvice(parseResult.data),
          mode: 'deterministic',
          fallback: true,
        });
      }
      throw nonStreamErr;
    }
  } catch (err: unknown) {
    const msg = sanitizeErrorMessage(err);
    console.error('Advisor route error:', msg);
    return NextResponse.json(
      {
        success: false,
        error: 'Advisor service encountered an error. Please try again.',
        errorCode: 'ADVISOR_ERROR',
        details: process.env.NODE_ENV === 'development' ? msg : undefined,
      },
      { status: 500 }
    );
  }
}
