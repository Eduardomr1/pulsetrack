import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { ProbeScheduleError } from '@/core/application/use-cases/compute-probe-schedule.use-case';
import { computeProbeScheduleUseCase } from '@/infrastructure/container';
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

const optionalRegions = z.preprocess(
  (val) => {
    if (val === null || val === undefined || val === '') return undefined;
    if (typeof val === 'string') {
      return val.split(',').map((item) => item.trim());
    }
    return val;
  },
  z
    .array(z.string().min(1, 'Region code cannot be empty'))
    .min(1)
    .max(16)
    .optional()
);

const probeScheduleQuerySchema = z
  .object({
    regions: optionalRegions,
    shardCount: optionalFiniteNumber(z.number().int().min(1).max(32)),
    maxHostRps: optionalFiniteNumber(z.number().positive().max(10_000)),
    maxHostProbesPerHour: optionalFiniteNumber(
      z.number().positive().max(36_000_000)
    ),
    minIntervalSeconds: optionalFiniteNumber(z.number().min(1).max(3600)),
    maxIntervalSeconds: optionalFiniteNumber(z.number().min(1).max(86_400)),
    jitterRatio: optionalFiniteNumber(z.number().min(0).max(1)),
    burstWindowSeconds: optionalFiniteNumber(z.number().int().min(1).max(300)),
    evaluationWindowSeconds: optionalFiniteNumber(
      z.number().int().min(60).max(86_400)
    ),
    burnRate: optionalFiniteNumber(z.number().min(0).max(10_000)),
    isBurnFiring: optionalBoolean,
    circuitState: z.enum(['CLOSED', 'OPEN', 'HALF_OPEN']).optional(),
    includePeers: optionalBoolean,
  })
  .refine(
    (data) =>
      data.minIntervalSeconds === undefined ||
      data.maxIntervalSeconds === undefined ||
      data.maxIntervalSeconds >= data.minIntervalSeconds,
    {
      message: 'maxIntervalSeconds must be >= minIntervalSeconds',
      path: ['maxIntervalSeconds'],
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
      regions: searchParams.get('regions') ?? undefined,
      shardCount: searchParams.get('shardCount') ?? undefined,
      maxHostRps: searchParams.get('maxHostRps') ?? undefined,
      maxHostProbesPerHour:
        searchParams.get('maxHostProbesPerHour') ?? undefined,
      minIntervalSeconds: searchParams.get('minIntervalSeconds') ?? undefined,
      maxIntervalSeconds: searchParams.get('maxIntervalSeconds') ?? undefined,
      jitterRatio: searchParams.get('jitterRatio') ?? undefined,
      burstWindowSeconds: searchParams.get('burstWindowSeconds') ?? undefined,
      evaluationWindowSeconds:
        searchParams.get('evaluationWindowSeconds') ?? undefined,
      burnRate: searchParams.get('burnRate') ?? undefined,
      isBurnFiring: searchParams.get('isBurnFiring') ?? undefined,
      circuitState: searchParams.get('circuitState') ?? undefined,
      includePeers: searchParams.get('includePeers') ?? undefined,
    };

    const parsed = probeScheduleQuerySchema.safeParse(rawQuery);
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

    const result = await computeProbeScheduleUseCase.execute({
      endpointId: id,
      regions: parsed.data.regions,
      shardCount: parsed.data.shardCount,
      maxHostRps: parsed.data.maxHostRps,
      maxHostProbesPerHour: parsed.data.maxHostProbesPerHour,
      minIntervalSeconds: parsed.data.minIntervalSeconds,
      maxIntervalSeconds: parsed.data.maxIntervalSeconds,
      jitterRatio: parsed.data.jitterRatio,
      burstWindowSeconds: parsed.data.burstWindowSeconds,
      evaluationWindowSeconds: parsed.data.evaluationWindowSeconds,
      burnRate: parsed.data.burnRate,
      isBurnFiring: parsed.data.isBurnFiring,
      circuitState: parsed.data.circuitState,
      includePeers: parsed.data.includePeers,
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
    if (error instanceof ProbeScheduleError) {
      const status = error.code === 'NOT_FOUND' ? 404 : 400;
      return NextResponse.json(
        { success: false, code: error.code, error: error.message },
        { status }
      );
    }
    const message =
      error instanceof Error
        ? error.message
        : 'Error computing probe schedule';
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
