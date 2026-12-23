import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { CapacityForecastError } from '@/core/application/use-cases/forecast-endpoint-capacity.use-case';
import { forecastEndpointCapacityUseCase } from '@/infrastructure/container';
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

const capacityForecastQuerySchema = z.object({
  windowHours: optionalFiniteNumber(z.number().min(1).max(720)),
  latencyBudgetMs: optionalFiniteNumber(z.number().positive()),
  sloTarget: optionalFiniteNumber(z.number().gt(0).lt(1)),
  horizonHours: optionalFiniteNumber(z.number().positive().max(720)),
  bucketMinutes: optionalFiniteNumber(z.number().int().min(1).max(1440)),
  sloWindowHours: optionalFiniteNumber(z.number().positive().max(8760)),
  minBuckets: optionalFiniteNumber(z.number().int().min(2).max(100)),
  maxSamples: optionalFiniteNumber(z.number().int().min(10).max(10_000)),
});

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
      latencyBudgetMs: searchParams.get('latencyBudgetMs') ?? undefined,
      sloTarget:
        searchParams.get('sloTarget') ??
        searchParams.get('sloAvailabilityTarget') ??
        undefined,
      horizonHours: searchParams.get('horizonHours') ?? undefined,
      bucketMinutes: searchParams.get('bucketMinutes') ?? undefined,
      sloWindowHours: searchParams.get('sloWindowHours') ?? undefined,
      minBuckets: searchParams.get('minBuckets') ?? undefined,
      maxSamples: searchParams.get('maxSamples') ?? undefined,
    };

    const parsed = capacityForecastQuerySchema.safeParse(rawQuery);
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

    const result = await forecastEndpointCapacityUseCase.execute({
      endpointId: id,
      windowHours: parsed.data.windowHours,
      latencyBudgetMs: parsed.data.latencyBudgetMs,
      sloAvailabilityTarget: parsed.data.sloTarget,
      horizonHours: parsed.data.horizonHours,
      bucketMinutes: parsed.data.bucketMinutes,
      sloWindowHours: parsed.data.sloWindowHours,
      minBucketsForForecast: parsed.data.minBuckets,
      maxSamples: parsed.data.maxSamples,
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
    if (error instanceof CapacityForecastError) {
      const status = error.code === 'NOT_FOUND' ? 404 : 400;
      return NextResponse.json(
        { success: false, code: error.code, error: error.message },
        { status }
      );
    }
    const message =
      error instanceof Error
        ? error.message
        : 'Error computing capacity forecast';
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
