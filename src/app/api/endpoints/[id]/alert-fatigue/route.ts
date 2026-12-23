import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { AlertFatigueError } from '@/core/application/use-cases/analyze-alert-fatigue.use-case';
import { analyzeAlertFatigueUseCase } from '@/infrastructure/container';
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

const alertFatigueQuerySchema = z.object({
  windowHours: optionalFiniteNumber(z.number().min(1).max(2160)),
  transientThresholdSeconds: optionalFiniteNumber(
    z.number().positive().max(86_400)
  ),
  flapWindowMinutes: optionalFiniteNumber(z.number().positive().max(1440)),
  flapTransitionThreshold: optionalFiniteNumber(z.number().int().min(2).max(100)),
  burstWindowMinutes: optionalFiniteNumber(z.number().positive().max(1440)),
  minBurstSize: optionalFiniteNumber(z.number().int().min(2).max(100)),
  quietHoursStartHour: optionalFiniteNumber(z.number().int().min(0).max(23)),
  quietHoursEndHour: optionalFiniteNumber(z.number().int().min(0).max(23)),
  timezoneOffsetMinutes: optionalFiniteNumber(
    z.number().int().min(-720).max(840)
  ),
  maxProbes: optionalFiniteNumber(z.number().int().min(10).max(20_000)),
  maxIncidents: optionalFiniteNumber(z.number().int().min(10).max(5000)),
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
      transientThresholdSeconds:
        searchParams.get('transientThresholdSeconds') ?? undefined,
      flapWindowMinutes: searchParams.get('flapWindowMinutes') ?? undefined,
      flapTransitionThreshold:
        searchParams.get('flapTransitionThreshold') ?? undefined,
      burstWindowMinutes: searchParams.get('burstWindowMinutes') ?? undefined,
      minBurstSize: searchParams.get('minBurstSize') ?? undefined,
      quietHoursStartHour: searchParams.get('quietHoursStartHour') ?? undefined,
      quietHoursEndHour: searchParams.get('quietHoursEndHour') ?? undefined,
      timezoneOffsetMinutes:
        searchParams.get('timezoneOffsetMinutes') ?? undefined,
      maxProbes: searchParams.get('maxProbes') ?? undefined,
      maxIncidents: searchParams.get('maxIncidents') ?? undefined,
    };

    const parsed = alertFatigueQuerySchema.safeParse(rawQuery);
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

    const result = await analyzeAlertFatigueUseCase.execute({
      endpointId: id,
      windowHours: parsed.data.windowHours,
      transientThresholdSeconds: parsed.data.transientThresholdSeconds,
      flapWindowMinutes: parsed.data.flapWindowMinutes,
      flapTransitionThreshold: parsed.data.flapTransitionThreshold,
      burstWindowMinutes: parsed.data.burstWindowMinutes,
      minBurstSize: parsed.data.minBurstSize,
      quietHoursStartHour: parsed.data.quietHoursStartHour,
      quietHoursEndHour: parsed.data.quietHoursEndHour,
      timezoneOffsetMinutes: parsed.data.timezoneOffsetMinutes,
      maxProbes: parsed.data.maxProbes,
      maxIncidents: parsed.data.maxIncidents,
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
    if (error instanceof AlertFatigueError) {
      const status = error.code === 'NOT_FOUND' ? 404 : 400;
      return NextResponse.json(
        { success: false, code: error.code, error: error.message },
        { status }
      );
    }
    const message =
      error instanceof Error
        ? error.message
        : 'Error analyzing alert fatigue';
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
