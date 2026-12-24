import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { ReleaseFreezeError } from '@/core/application/use-cases/evaluate-release-freeze.use-case';
import { evaluateReleaseFreezeUseCase } from '@/infrastructure/container';
import { initDatabase } from '@/infrastructure/db/migrate-local';

let isDbReady = false;
async function ensureDb(): Promise<void> {
  if (!isDbReady) {
    await initDatabase();
    isDbReady = true;
  }
}

const optionalFiniteNumber = (schema: z.ZodNumber) =>
  z.preprocess((val) => {
    if (val === null || val === undefined || val === '') return undefined;
    const num = Number(val);
    return Number.isFinite(num) ? num : val;
  }, schema.optional());

const optionalBoolean = z.preprocess((val) => {
  if (val === null || val === undefined || val === '') return undefined;
  if (val === 'true' || val === true) return true;
  if (val === 'false' || val === false) return false;
  return val;
}, z.boolean().optional());

const optionalTier = z.preprocess(
  (val) => {
    if (val === null || val === undefined) return undefined;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return trimmed === '' ? undefined : trimmed;
    }
    return val;
  },
  z.enum(['STANDARD', 'HIGH_RISK', 'EMERGENCY_HOTFIX']).optional()
);

const ISO_8601_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;

const optionalIsoTimestamp = z.preprocess(
  (val) => {
    if (val === null || val === undefined) return undefined;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return trimmed === '' ? undefined : trimmed;
    }
    return val;
  },
  z
    .string()
    .refine(
      (val) => ISO_8601_PATTERN.test(val) && Number.isFinite(Date.parse(val)),
      { message: 'Must be a valid ISO-8601 timestamp' }
    )
    .optional()
);

const releaseFreezeQuerySchema = z
  .object({
    windowHours: optionalFiniteNumber(z.number().min(1).max(2160)),
    tier: optionalTier,
    minRemainingBudgetPct: optionalFiniteNumber(z.number().min(0).max(100)),
    emergencyHotfixOverride: optionalBoolean,
    nowIso: optionalIsoTimestamp,
  })
  .refine(
    (data) =>
      !(data.emergencyHotfixOverride === true && data.tier !== 'EMERGENCY_HOTFIX'),
    {
      message: 'emergencyHotfixOverride=true requires tier=EMERGENCY_HOTFIX',
      path: ['emergencyHotfixOverride'],
    }
  );

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await ensureDb();
    const { id } = await params;
    const { searchParams } = new URL(request.url, 'http://localhost');

    const rawQuery = {
      windowHours: searchParams.get('windowHours') ?? undefined,
      tier: searchParams.get('tier') ?? undefined,
      minRemainingBudgetPct:
        searchParams.get('minRemainingBudgetPct') ?? undefined,
      emergencyHotfixOverride:
        searchParams.get('emergencyHotfixOverride') ?? undefined,
      nowIso: searchParams.get('nowIso') ?? undefined,
    };

    const parsed = releaseFreezeQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue?.path.join('.') || 'query';
      return NextResponse.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          error: `${field}: ${issue?.message ?? 'Invalid query parameter'}`,
        },
        { status: 400 }
      );
    }

    const result = await evaluateReleaseFreezeUseCase.execute({
      endpointId: id,
      windowHours: parsed.data.windowHours,
      tier: parsed.data.tier,
      minRemainingBudgetPct: parsed.data.minRemainingBudgetPct,
      emergencyHotfixOverride: parsed.data.emergencyHotfixOverride,
      nowIso: parsed.data.nowIso,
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
    if (error instanceof ReleaseFreezeError) {
      const status = error.code === 'NOT_FOUND' ? 404 : 400;
      return NextResponse.json(
        { success: false, code: error.code, error: error.message },
        { status }
      );
    }
    const message =
      error instanceof Error
        ? error.message
        : 'Error evaluating release freeze policy';
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
