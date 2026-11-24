import { NextRequest, NextResponse } from 'next/server';
import { SlaScorecardError } from '@/core/application/use-cases/generate-sla-scorecard.use-case';
import { generateSlaScorecardUseCase } from '@/infrastructure/container';
import { initDatabase } from '@/infrastructure/db/migrate-local';

let isDbReady = false;
async function ensureDb(): Promise<void> {
  if (!isDbReady) {
    await initDatabase();
    isDbReady = true;
  }
}

function parseOptionalNumber(
  raw: string | null,
  fieldName: string,
  validate: (val: number) => boolean,
  errorMessage: string
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  if (raw === null || raw.trim().length === 0) {
    return { ok: true, value: undefined };
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !validate(parsed)) {
    return { ok: false, error: `${fieldName}: ${errorMessage}` };
  }
  return { ok: true, value: parsed };
}

function parseOptionalDate(
  raw: string | null,
  fieldName: string
): { ok: true; value: Date | undefined } | { ok: false; error: string } {
  if (raw === null || raw.trim().length === 0) {
    return { ok: true, value: undefined };
  }
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) {
    return { ok: false, error: `${fieldName} debe ser una fecha ISO-8601 válida` };
  }
  return { ok: true, value: parsed };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await ensureDb();
    const { id } = await params;
    const { searchParams } = new URL(request.url, 'http://localhost');

    const format = (searchParams.get('format') ?? 'json').toLowerCase();
    if (format !== 'json' && format !== 'markdown') {
      return NextResponse.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          error: 'format debe ser "json" o "markdown"',
        },
        { status: 400 }
      );
    }

    const month = searchParams.get('month')?.trim() || undefined;
    const rawFrom = searchParams.get('from');
    const rawTo = searchParams.get('to');

    if (month && (rawFrom || rawTo)) {
      return NextResponse.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          error: 'No combine el parámetro "month" con "from"/"to"',
        },
        { status: 400 }
      );
    }

    if ((rawFrom && !rawTo) || (!rawFrom && rawTo)) {
      return NextResponse.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          error: 'Debe especificar ambos parámetros "from" y "to" al definir un rango personalizado',
        },
        { status: 400 }
      );
    }

    const fromRes = parseOptionalDate(rawFrom, 'from');
    if (!fromRes.ok) {
      return NextResponse.json(
        { success: false, code: 'VALIDATION_ERROR', error: fromRes.error },
        { status: 400 }
      );
    }
    const toRes = parseOptionalDate(rawTo, 'to');
    if (!toRes.ok) {
      return NextResponse.json(
        { success: false, code: 'VALIDATION_ERROR', error: toRes.error },
        { status: 400 }
      );
    }

    const targetSloRes = parseOptionalNumber(
      searchParams.get('targetSlo'),
      'targetSlo',
      (v) => v > 0 && v < 100,
      'debe ubicarse en el rango (0, 100)'
    );
    if (!targetSloRes.ok) {
      return NextResponse.json(
        { success: false, code: 'VALIDATION_ERROR', error: targetSloRes.error },
        { status: 400 }
      );
    }

    const targetApdexRes = parseOptionalNumber(
      searchParams.get('targetApdex'),
      'targetApdex',
      (v) => v > 0 && v <= 1,
      'debe ubicarse en el rango (0, 1]'
    );
    if (!targetApdexRes.ok) {
      return NextResponse.json(
        { success: false, code: 'VALIDATION_ERROR', error: targetApdexRes.error },
        { status: 400 }
      );
    }

    const apdexThresholdRes = parseOptionalNumber(
      searchParams.get('apdexThresholdMs'),
      'apdexThresholdMs',
      (v) => v > 0,
      'debe ser mayor a 0 ms'
    );
    if (!apdexThresholdRes.ok) {
      return NextResponse.json(
        { success: false, code: 'VALIDATION_ERROR', error: apdexThresholdRes.error },
        { status: 400 }
      );
    }

    const p95TargetRes = parseOptionalNumber(
      searchParams.get('p95TargetMs'),
      'p95TargetMs',
      (v) => v > 0,
      'debe ser mayor a 0 ms'
    );
    if (!p95TargetRes.ok) {
      return NextResponse.json(
        { success: false, code: 'VALIDATION_ERROR', error: p95TargetRes.error },
        { status: 400 }
      );
    }

    const scorecard = await generateSlaScorecardUseCase.execute({
      endpointId: id,
      month,
      windowStart: fromRes.value,
      windowEnd: toRes.value,
      targetSlaPercentage: targetSloRes.value,
      targetApdexScore: targetApdexRes.value,
      apdexThresholdMs: apdexThresholdRes.value,
      p95SloTargetMs: p95TargetRes.value,
    });

    if (format === 'markdown') {
      const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
      const safePeriod = scorecard.report.periodLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
      return new NextResponse(scorecard.report.markdown, {
        status: 200,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="sla-report-${safeId}-${safePeriod}.md"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    return NextResponse.json({
      success: true,
      data: scorecard,
    });
  } catch (error) {
    if (error instanceof SlaScorecardError) {
      const status = error.code === 'NOT_FOUND' ? 404 : 400;
      return NextResponse.json(
        { success: false, code: error.code, error: error.message },
        { status }
      );
    }
    const message =
      error instanceof Error ? error.message : 'Error al generar el reporte ejecutivo SLA';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
