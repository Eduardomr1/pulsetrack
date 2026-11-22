import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { manageServiceTopologyUseCase } from '@/infrastructure/container';
import { initDatabase } from '@/infrastructure/db/migrate-local';
import {
  TopologyErrorCode,
  TopologyOperationError,
} from '@/core/application/use-cases/manage-service-topology.use-case';

let isDbReady = false;
async function ensureDb(): Promise<void> {
  if (!isDbReady) {
    await initDatabase();
    isDbReady = true;
  }
}

const registerDependencySchema = z.object({
  id: z.string().trim().min(1).optional(),
  sourceServiceId: z.string().trim().min(1, 'sourceServiceId es obligatorio'),
  targetServiceId: z.string().trim().min(1, 'targetServiceId es obligatorio'),
  type: z.enum(['HARD', 'SOFT', 'FALLBACK']).default('HARD'),
  timeoutMs: z.number().finite().positive().max(120_000).nullable().optional(),
  fallbackServiceId: z.string().trim().min(1).nullable().optional(),
});

function mapErrorStatus(code: TopologyErrorCode): number {
  switch (code) {
    case 'NOT_FOUND':
      return 404;
    case 'DUPLICATE_EDGE':
    case 'CYCLE_DETECTED':
      return 409;
    case 'VALIDATION_ERROR':
      return 400;
  }
}

export async function GET(request: NextRequest) {
  try {
    await ensureDb();
    const { searchParams } = new URL(request.url);
    const simulateFailure = searchParams.get('simulateFailure')?.trim() || undefined;
    const rawLookback = searchParams.get('lookbackHours');
    let lookbackHours: number | undefined;

    if (rawLookback !== null && rawLookback.trim().length > 0) {
      const parsed = Number(rawLookback);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 720) {
        return NextResponse.json(
          {
            success: false,
            error: 'lookbackHours debe ser un número entre 1 y 720',
          },
          { status: 400 }
        );
      }
      lookbackHours = parsed;
    }

    const snapshot = await manageServiceTopologyUseCase.getTopologySnapshot({
      simulateFailureEndpointId: simulateFailure,
      lookbackHours,
    });

    return NextResponse.json({
      success: true,
      data: snapshot,
    });
  } catch (error) {
    if (error instanceof TopologyOperationError) {
      return NextResponse.json(
        { success: false, code: error.code, error: error.message },
        { status: mapErrorStatus(error.code) }
      );
    }
    const message =
      error instanceof Error ? error.message : 'Error al consultar la topología de servicios';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    await ensureDb();
    const rawBody: unknown = await request.json();
    const parsed = registerDependencySchema.safeParse(rawBody);

    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          error: parsed.error.issues.map((issue) => issue.message).join('; '),
        },
        { status: 400 }
      );
    }

    const result = await manageServiceTopologyUseCase.registerDependency(parsed.data);

    return NextResponse.json(
      {
        success: true,
        message: 'Dependencia de servicio registrada exitosamente',
        data: {
          dependency: result.dependency.toJSON(),
          validation: result.validation,
          systemSpofs: result.systemSpofs,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof TopologyOperationError) {
      return NextResponse.json(
        { success: false, code: error.code, error: error.message },
        { status: mapErrorStatus(error.code) }
      );
    }
    const message =
      error instanceof Error ? error.message : 'Error al registrar dependencia de servicio';
    return NextResponse.json({ success: false, error: message }, { status: 400 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    await ensureDb();
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id')?.trim();

    if (!id) {
      return NextResponse.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          error: 'El parámetro query "id" es obligatorio para eliminar una dependencia',
        },
        { status: 400 }
      );
    }

    const removed = await manageServiceTopologyUseCase.removeDependency(id);
    return NextResponse.json({
      success: true,
      message: 'Dependencia eliminada correctamente',
      data: removed,
    });
  } catch (error) {
    if (error instanceof TopologyOperationError) {
      return NextResponse.json(
        { success: false, code: error.code, error: error.message },
        { status: mapErrorStatus(error.code) }
      );
    }
    const message =
      error instanceof Error ? error.message : 'Error al eliminar dependencia de servicio';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
