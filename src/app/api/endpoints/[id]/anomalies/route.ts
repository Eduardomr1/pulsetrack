import { NextRequest, NextResponse } from 'next/server';
import {
  AnomalyTimeframe,
  LatencyAnomalyError,
} from '@/core/application/use-cases/detect-latency-anomalies.use-case';
import { detectLatencyAnomaliesUseCase } from '@/infrastructure/container';
import { initDatabase } from '@/infrastructure/db/migrate-local';

const ALLOWED_TIMEFRAMES: ReadonlySet<string> = new Set([
  '1h',
  '6h',
  '24h',
  '7d',
  '30d',
]);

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
    return {
      ok: false,
      error: `${fieldName} must be a valid ISO-8601 date`,
    };
  }
  return { ok: true, value: parsed };
}

function parseOptionalBoolean(
  raw: string | null,
  fieldName: string
): { ok: true; value: boolean | undefined } | { ok: false; error: string } {
  if (raw === null || raw.trim().length === 0) {
    return { ok: true, value: undefined };
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true') return { ok: true, value: true };
  if (normalized === 'false') return { ok: true, value: false };
  return { ok: false, error: `${fieldName} must be "true" or "false"` };
}

function validationError(error: string) {
  return NextResponse.json(
    { success: false, code: 'VALIDATION_ERROR', error },
    { status: 400 }
  );
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await ensureDb();
    const { id } = await params;
    const { searchParams } = new URL(request.url, 'http://localhost');

    const rawTimeframe = searchParams.get('timeframe')?.trim() || undefined;
    if (rawTimeframe && !ALLOWED_TIMEFRAMES.has(rawTimeframe)) {
      return validationError(
        'timeframe must be one of: 1h, 6h, 24h, 7d, 30d'
      );
    }
    const timeframe = rawTimeframe as AnomalyTimeframe | undefined;

    const rawFrom = searchParams.get('from');
    const rawTo = searchParams.get('to');
    if (timeframe && (rawFrom || rawTo)) {
      return validationError('Do not combine "timeframe" with "from"/"to"');
    }
    if ((rawFrom && !rawTo) || (!rawFrom && rawTo)) {
      return validationError(
        'Both "from" and "to" query parameters are required for a custom range'
      );
    }

    const fromRes = parseOptionalDate(rawFrom, 'from');
    if (!fromRes.ok) return validationError(fromRes.error);

    const toRes = parseOptionalDate(rawTo, 'to');
    if (!toRes.ok) return validationError(toRes.error);

    const rawBaselineFrom = searchParams.get('baselineFrom');
    const rawBaselineTo = searchParams.get('baselineTo');
    if ((rawBaselineFrom && !rawBaselineTo) || (!rawBaselineFrom && rawBaselineTo)) {
      return validationError(
        'Both "baselineFrom" and "baselineTo" are required for an explicit baseline range'
      );
    }

    const baselineFromRes = parseOptionalDate(rawBaselineFrom, 'baselineFrom');
    if (!baselineFromRes.ok) return validationError(baselineFromRes.error);

    const baselineToRes = parseOptionalDate(rawBaselineTo, 'baselineTo');
    if (!baselineToRes.ok) return validationError(baselineToRes.error);

    const ewmaAlphaRes = parseOptionalNumber(
      searchParams.get('ewmaAlpha'),
      'ewmaAlpha',
      (v) => v > 0 && v <= 1,
      'must be in (0, 1]'
    );
    if (!ewmaAlphaRes.ok) return validationError(ewmaAlphaRes.error);

    const baselineRatioRes = parseOptionalNumber(
      searchParams.get('baselineRatio'),
      'baselineRatio',
      (v) => v >= 0.2 && v <= 0.9,
      'must be in [0.2, 0.9]'
    );
    if (!baselineRatioRes.ok) return validationError(baselineRatioRes.error);

    const modZRes = parseOptionalNumber(
      searchParams.get('modifiedZScoreThreshold'),
      'modifiedZScoreThreshold',
      (v) => v > 0,
      'must be greater than 0'
    );
    if (!modZRes.ok) return validationError(modZRes.error);

    const iqrMultRes = parseOptionalNumber(
      searchParams.get('iqrMultiplier'),
      'iqrMultiplier',
      (v) => v > 0,
      'must be greater than 0'
    );
    if (!iqrMultRes.ok) return validationError(iqrMultRes.error);

    const minDeltaRes = parseOptionalNumber(
      searchParams.get('minOutlierDeltaMs'),
      'minOutlierDeltaMs',
      (v) => v >= 0,
      'must be >= 0'
    );
    if (!minDeltaRes.ok) return validationError(minDeltaRes.error);

    const p95RatioRes = parseOptionalNumber(
      searchParams.get('p95RegressionRatioThreshold'),
      'p95RegressionRatioThreshold',
      (v) => v > 1,
      'must be greater than 1'
    );
    if (!p95RatioRes.ok) return validationError(p95RatioRes.error);

    const p99RatioRes = parseOptionalNumber(
      searchParams.get('p99RegressionRatioThreshold'),
      'p99RegressionRatioThreshold',
      (v) => v > 1,
      'must be greater than 1'
    );
    if (!p99RatioRes.ok) return validationError(p99RatioRes.error);

    const ewmaShiftRes = parseOptionalNumber(
      searchParams.get('ewmaShiftRatioThreshold'),
      'ewmaShiftRatioThreshold',
      (v) => v > 1,
      'must be greater than 1'
    );
    if (!ewmaShiftRes.ok) return validationError(ewmaShiftRes.error);

    const minTailDeltaRes = parseOptionalNumber(
      searchParams.get('minTailRegressionDeltaMs'),
      'minTailRegressionDeltaMs',
      (v) => v >= 0,
      'must be >= 0'
    );
    if (!minTailDeltaRes.ok) return validationError(minTailDeltaRes.error);

    const minSamplesRes = parseOptionalNumber(
      searchParams.get('minSamplesForDetection'),
      'minSamplesForDetection',
      (v) => Number.isInteger(v) && v >= 4,
      'must be an integer >= 4'
    );
    if (!minSamplesRes.ok) return validationError(minSamplesRes.error);

    const maxSamplesRes = parseOptionalNumber(
      searchParams.get('maxSamples'),
      'maxSamples',
      (v) => Number.isInteger(v) && v >= 10 && v <= 5000,
      'must be an integer between 10 and 5000'
    );
    if (!maxSamplesRes.ok) return validationError(maxSamplesRes.error);

    const sloTargetRes = parseOptionalNumber(
      searchParams.get('sloTargetP95Ms'),
      'sloTargetP95Ms',
      (v) => v > 0,
      'must be greater than 0'
    );
    if (!sloTargetRes.ok) return validationError(sloTargetRes.error);

    const excludeFailedRes = parseOptionalBoolean(
      searchParams.get('excludeFailedSamples'),
      'excludeFailedSamples'
    );
    if (!excludeFailedRes.ok) return validationError(excludeFailedRes.error);

    const result = await detectLatencyAnomaliesUseCase.execute({
      endpointId: id,
      timeframe,
      from: fromRes.value,
      to: toRes.value,
      baselineFrom: baselineFromRes.value,
      baselineTo: baselineToRes.value,
      ewmaAlpha: ewmaAlphaRes.value,
      baselineRatio: baselineRatioRes.value,
      modifiedZScoreThreshold: modZRes.value,
      iqrMultiplier: iqrMultRes.value,
      minOutlierDeltaMs: minDeltaRes.value,
      p95RegressionRatioThreshold: p95RatioRes.value,
      p99RegressionRatioThreshold: p99RatioRes.value,
      ewmaShiftRatioThreshold: ewmaShiftRes.value,
      minTailRegressionDeltaMs: minTailDeltaRes.value,
      minSamplesForDetection: minSamplesRes.value,
      maxSamples: maxSamplesRes.value,
      sloTargetP95Ms: sloTargetRes.value,
      excludeFailedSamples: excludeFailedRes.value,
    });

    return NextResponse.json(
      {
        success: true,
        data: result,
      },
      {
        headers: {
          'Cache-Control': 'no-store',
        },
      }
    );
  } catch (error) {
    if (error instanceof LatencyAnomalyError) {
      const status = error.code === 'NOT_FOUND' ? 404 : 400;
      return NextResponse.json(
        { success: false, code: error.code, error: error.message },
        { status }
      );
    }
    const message =
      error instanceof Error
        ? error.message
        : 'Error detecting latency anomalies';
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
