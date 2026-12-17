import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { CanaryReleaseGateError } from '@/core/application/use-cases/evaluate-canary-release.use-case';
import { CanaryProbeSample } from '@/core/domain/services/canary-release-gate.service';
import { evaluateCanaryReleaseUseCase } from '@/infrastructure/container';
import { initDatabase } from '@/infrastructure/db/migrate-local';

let isDbReady = false;
async function ensureDb(): Promise<void> {
  if (!isDbReady) {
    await initDatabase();
    isDbReady = true;
  }
}

const isoDateSchema = z
  .string()
  .trim()
  .min(1, 'Date string cannot be empty')
  .refine((val) => Number.isFinite(new Date(val).getTime()), {
    message: 'Must be a valid ISO-8601 date string',
  })
  .transform((val) => new Date(val));

const probeSampleSchema = z.object({
  sampleId: z.string().trim().min(1).optional(),
  timestamp: isoDateSchema,
  totalMs: z.number().finite().nonnegative(),
  status: z
    .enum(['HEALTHY', 'OPERATIONAL', 'DEGRADED', 'DOWN', 'UNKNOWN'])
    .optional(),
  isFailed: z.boolean().optional(),
  isDegraded: z.boolean().optional(),
  dnsLookupMs: z.number().finite().nonnegative().optional(),
  tcpConnectMs: z.number().finite().nonnegative().optional(),
  tlsHandshakeMs: z.number().finite().nonnegative().optional(),
  ttfbMs: z.number().finite().nonnegative().optional(),
  contentTransferMs: z.number().finite().nonnegative().optional(),
});

const policySchema = z.object({
  minBaselineSamples: z.number().int().min(1).optional(),
  minCandidateSamples: z.number().int().min(1).optional(),
  degradedErrorWeight: z.number().finite().min(0).max(1).optional(),
  maxErrorRateDeltaHold: z.number().finite().min(0).max(1).optional(),
  maxErrorRateDeltaRollback: z.number().finite().min(0).max(1).optional(),
  maxAbsoluteErrorRateRollback: z.number().finite().gt(0).max(1).optional(),
  p95RegressionHoldRatio: z.number().finite().gt(1).optional(),
  p95RegressionRollbackRatio: z.number().finite().gt(1).optional(),
  p99RegressionHoldRatio: z.number().finite().gt(1).optional(),
  p99RegressionRollbackRatio: z.number().finite().gt(1).optional(),
  minLatencyRegressionDeltaMs: z.number().finite().min(0).optional(),
  sloTargetP95Ms: z.number().finite().gt(0).optional(),
  rollbackOnSloP95Breach: z.boolean().optional(),
  targetSloPercentage: z.number().finite().gt(0).lt(100).optional(),
  sloWindowDays: z.number().int().min(1).max(90).optional(),
  checkIntervalSeconds: z.number().finite().min(5).optional(),
  minRemainingErrorBudgetHoldPercent: z
    .number()
    .finite()
    .min(0)
    .max(100)
    .optional(),
  minRemainingErrorBudgetRollbackPercent: z
    .number()
    .finite()
    .min(0)
    .max(100)
    .optional(),
  maxBurnRateHold: z.number().finite().gt(0).optional(),
  maxBurnRateRollback: z.number().finite().gt(0).optional(),
  freezeOnOpenCriticalIncident: z.boolean().optional(),
  criticalIncidentVerdict: z.enum(['AUTO', 'HOLD', 'ROLLBACK']).optional(),
  holdOnOpenWarningIncident: z.boolean().optional(),
  allowDuringMaintenance: z.boolean().optional(),
  excludeMaintenanceSamples: z.boolean().optional(),
  promoteMinScore: z.number().finite().gt(0).max(100).optional(),
  rollbackMinScore: z.number().finite().min(0).lt(100).optional(),
  weights: z
    .object({
      errorRate: z.number().finite().min(0).optional(),
      latency: z.number().finite().min(0).optional(),
      errorBudget: z.number().finite().min(0).optional(),
      incidentStability: z.number().finite().min(0).optional(),
    })
    .optional(),
});

const canaryGateBodySchema = z.object({
  releaseVersion: z.string().trim().min(1).max(120).optional(),
  canaryId: z.string().trim().min(1).max(120).optional(),
  evaluationTime: isoDateSchema.optional(),
  baselineFrom: isoDateSchema.optional(),
  baselineTo: isoDateSchema.optional(),
  candidateFrom: isoDateSchema.optional(),
  candidateTo: isoDateSchema.optional(),
  baselineWindowMinutes: z.number().finite().min(5).max(43_200).optional(),
  candidateWindowMinutes: z.number().finite().min(1).max(10_080).optional(),
  sloWindowDays: z.number().int().min(1).max(90).optional(),
  maxSamples: z.number().int().min(10).max(5000).optional(),
  baselineSamples: z.array(probeSampleSchema).max(5000).optional(),
  candidateSamples: z.array(probeSampleSchema).max(5000).optional(),
  policy: policySchema.optional(),
});

function validationError(error: string) {
  return NextResponse.json(
    { success: false, code: 'VALIDATION_ERROR', error },
    { status: 400 }
  );
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await ensureDb();
    const { id } = await params;

    const rawText = await request.text();
    let rawBody: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        rawBody = JSON.parse(rawText);
      } catch {
        return validationError('Invalid JSON request body');
      }
    }

    if (
      typeof rawBody !== 'object' ||
      rawBody === null ||
      Array.isArray(rawBody)
    ) {
      return validationError('Request body must be a JSON object');
    }

    const parsed = canaryGateBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) =>
          issue.path.length > 0
            ? `${issue.path.join('.')}: ${issue.message}`
            : issue.message
        )
        .join('; ');
      return validationError(issues);
    }

    const data = parsed.data;
    const result = await evaluateCanaryReleaseUseCase.execute({
      endpointId: id,
      releaseVersion: data.releaseVersion,
      canaryId: data.canaryId,
      evaluationTime: data.evaluationTime,
      baselineFrom: data.baselineFrom,
      baselineTo: data.baselineTo,
      candidateFrom: data.candidateFrom,
      candidateTo: data.candidateTo,
      baselineWindowMinutes: data.baselineWindowMinutes,
      candidateWindowMinutes: data.candidateWindowMinutes,
      sloWindowDays: data.sloWindowDays,
      maxSamples: data.maxSamples,
      baselineSamples: data.baselineSamples as
        | readonly CanaryProbeSample[]
        | undefined,
      candidateSamples: data.candidateSamples as
        | readonly CanaryProbeSample[]
        | undefined,
      policy: data.policy,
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
    if (error instanceof CanaryReleaseGateError) {
      const status = error.code === 'NOT_FOUND' ? 404 : 400;
      return NextResponse.json(
        { success: false, code: error.code, error: error.message },
        { status }
      );
    }
    const message =
      error instanceof Error
        ? error.message
        : 'Error evaluating canary release gate';
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
