import { NextRequest, NextResponse } from 'next/server';
import {
  MultiRegionQuorumService,
  RegionalProbeSnapshot,
} from '@/core/domain/services/multi-region-quorum.service';
import { endpointRepository, multiRegionSimulatorService } from '@/infrastructure/container';
import { RegionProbeResult } from '@/infrastructure/prober/multi-region-simulator';

function parseQuorumRatioParam(request: NextRequest): number | undefined | null {
  const { searchParams } = new URL(request.url, 'http://localhost');
  const rawQuorum = searchParams.get('quorumRatio');
  if (rawQuorum === null || rawQuorum.trim().length === 0) {
    return undefined;
  }
  const parsed = Number(rawQuorum);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) {
    return null;
  }
  return parsed;
}

function toRegionalSnapshots(
  regionalResults: readonly RegionProbeResult[]
): RegionalProbeSnapshot[] {
  return regionalResults.map((result) => ({
    region: result.regionCode,
    regionName: result.regionName,
    status: result.status === 'HEALTHY' ? 'OPERATIONAL' : result.status,
    latencyMs: result.latency.totalMs,
    statusCode: result.statusCode,
    errorMessage: result.errorMessage,
  }));
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const quorumRatio = parseQuorumRatioParam(request);
    if (quorumRatio === null) {
      return NextResponse.json(
        {
          success: false,
          error: 'quorumRatio debe ser un número finito en el rango (0, 1]',
        },
        { status: 400 }
      );
    }

    const { id } = await params;
    const endpoint = await endpointRepository.findById(id);

    if (!endpoint) {
      return NextResponse.json(
        { success: false, error: 'Endpoint no encontrado' },
        { status: 404 }
      );
    }

    const regionalResults = await multiRegionSimulatorService.probeAllRegions(endpoint);
    const quorumAnalysis = MultiRegionQuorumService.evaluate(
      toRegionalSnapshots(regionalResults),
      quorumRatio !== undefined ? { quorumRatio } : {}
    );

    return NextResponse.json({
      success: true,
      data: {
        endpointId: endpoint.id,
        endpointName: endpoint.name,
        targetUrl: endpoint.url.value,
        timestamp: new Date().toISOString(),
        regions: regionalResults,
        quorumAnalysis,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error al sondar regiones';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // Re-use same handler for POST
  return GET(request, { params });
}
