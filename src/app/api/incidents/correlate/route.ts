import { NextRequest, NextResponse } from 'next/server';
import { correlateActiveIncidentsUseCase } from '@/infrastructure/container';
import { initDatabase } from '@/infrastructure/db/migrate-local';

let isDbReady = false;
async function ensureDb(): Promise<void> {
  if (!isDbReady) {
    await initDatabase();
    isDbReady = true;
  }
}

function parseBoundedNumber(
  raw: string | null,
  min: number,
  max: number
): number | undefined | null {
  if (raw === null || raw.trim().length === 0) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    return null;
  }
  return value;
}

export async function GET(request: NextRequest) {
  try {
    await ensureDb();
    const { searchParams } = new URL(request.url);

    const temporalWindowMinutes = parseBoundedNumber(
      searchParams.get('temporalWindowMinutes'),
      1,
      1440
    );
    if (temporalWindowMinutes === null) {
      return NextResponse.json(
        {
          success: false,
          error: 'temporalWindowMinutes debe ubicarse entre 1 y 1440 minutos',
        },
        { status: 400 }
      );
    }

    const probeJitterToleranceMinutes = parseBoundedNumber(
      searchParams.get('probeJitterToleranceMinutes'),
      0,
      60
    );
    if (probeJitterToleranceMinutes === null) {
      return NextResponse.json(
        {
          success: false,
          error: 'probeJitterToleranceMinutes debe ubicarse entre 0 y 60 minutos',
        },
        { status: 400 }
      );
    }

    const minConfidenceScore = parseBoundedNumber(
      searchParams.get('minConfidenceScore'),
      0,
      100
    );
    if (minConfidenceScore === null) {
      return NextResponse.json(
        {
          success: false,
          error: 'minConfidenceScore debe ubicarse entre 0 y 100',
        },
        { status: 400 }
      );
    }

    const incidentLimit = parseBoundedNumber(searchParams.get('limit'), 1, 500);
    if (incidentLimit === null) {
      return NextResponse.json(
        {
          success: false,
          error: 'limit debe ubicarse entre 1 y 500',
        },
        { status: 400 }
      );
    }

    const includeResolved = searchParams.get('includeResolved') === 'true';

    const analysis = await correlateActiveIncidentsUseCase.execute({
      temporalWindowMinutes,
      probeJitterToleranceMinutes,
      minConfidenceScore,
      includeResolved,
      incidentLimit,
    });

    return NextResponse.json({
      success: true,
      data: analysis,
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Error al correlacionar incidentes con la topología';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
