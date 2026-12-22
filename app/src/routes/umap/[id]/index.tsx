import {
  type VoidComponent,
  Show,
  createEffect,
  createSignal,
  onCleanup,
  Suspense,
} from "solid-js";
import {
  createAsync,
  query,
  revalidate,
  useAction,
  useNavigate,
  useParams,
} from "@solidjs/router";
import { Link } from "~/components/ui/link";
import { Text } from "~/components/ui/text";
import { Box, Container, Grid, Stack } from "styled-system/jsx";
import { fetchUmapPoints } from "~/services/umap.service";
import { fetchUmapRun } from "~/services/umap/umap.queries";
import {
  deleteUmapRun,
  regenerateUmapRegionsAction,
} from "~/services/umap/umap.actions";
import { getParamEntries } from "~/features/umap/format";
import { type UmapDetailData } from "~/features/umap/detail-types";
import { useUmapCanvas } from "~/features/umap/useUmapCanvas";
import { UmapRunCanvasCard } from "~/features/umap/UmapRunCanvasCard";
import { UmapRunMetadataCard } from "~/features/umap/UmapRunMetadataCard";
import { UmapRunParamsCard } from "~/features/umap/UmapRunParamsCard";
import { UmapRunRegionsCard } from "~/features/umap/UmapRunRegionsCard";

const UmapDetail: VoidComponent = () => {
  const params = useParams<{ id: string }>();
  const navigate = useNavigate();
  const runDelete = useAction(deleteUmapRun);
  const runRegenerateRegions = useAction(regenerateUmapRegionsAction);
  const [busy, setBusy] = createSignal(false);
  const [regeneratingRegions, setRegeneratingRegions] = createSignal(false);

  // Keys of reads that failed. The router keeps a failed read and hands it to
  // the next visit, so drop it when the page leaves that run. Dropping it
  // sooner would leave "Refresh points" nothing to revalidate.
  const failedReads = new Set<string>();
  createEffect(() => {
    const id = params.id;
    onCleanup(() => {
      for (const key of [
        fetchUmapRun.keyFor(id),
        fetchUmapPoints.keyFor(id),
      ]) {
        if (failedReads.delete(key)) query.delete(key);
      }
    });
  });

  const detail = createAsync<UmapDetailData | null>(async (prev) => {
    const id = params.id;
    if (!id) return null;

    // A failed reread keeps this run's last result whole, so the cards agree.
    const kept = prev?.meta.id === id ? prev : undefined;

    // Start both reads before the first await. A query called after it isn't
    // tracked, so revalidating it would not rerun this.
    const runRead = fetchUmapRun(id);
    const pointsRead = fetchUmapPoints(id).catch((error) => {
      console.warn("[UmapDetail] points read failed", error);
      failedReads.add(fetchUmapPoints.keyFor(id));
      return null;
    });

    try {
      const run = await runRead;
      if (!run) return null;
      const points = await pointsRead;
      if (!points && kept) return kept;
      return { meta: run, points: points ?? [] };
    } catch (error) {
      console.warn("[UmapDetail] run read failed", error);
      failedReads.add(fetchUmapRun.keyFor(id));
      if (!kept) throw error;
      return kept;
    }
  });

  const { setCanvasContainerEl, setCanvasEl } = useUmapCanvas({ detail });

  // The run too, so a run deleted elsewhere shows as missing.
  const rereadRun = (id: string) =>
    revalidate([fetchUmapRun.keyFor(id), fetchUmapPoints.keyFor(id)]);

  const refreshPoints = () => {
    if (params.id) void rereadRun(params.id);
  };

  const handleDelete = async () => {
    if (!confirm("Delete this UMAP run?")) return;

    try {
      setBusy(true);
      console.log("[UmapDetail] deleteRun", { id: params.id });
      await runDelete({ id: params.id });
      navigate("/umap");
    } catch (error) {
      console.error(error);
      alert("Failed to delete run");
    } finally {
      setBusy(false);
    }
  };

  const handleRegenerateRegions = async () => {
    const id = params.id;
    if (!id) return;
    try {
      setRegeneratingRegions(true);
      await runRegenerateRegions({ id });
      await rereadRun(id);
    } catch (error) {
      console.error(error);
      // A run deleted elsewhere fails here. The page says it is gone.
      await rereadRun(id);
      const run = await fetchUmapRun(id).catch(() => undefined);
      if (run !== null) alert("Failed to regenerate regions");
    } finally {
      setRegeneratingRegions(false);
    }
  };

  return (
    <Box as="main" minH="100vh" bg="bg.default" color="fg.default">
      <Container py="4" px="4" maxW="1440px">
        <Suspense
          fallback={
            <Box borderWidth="1px" borderColor="border" borderRadius="l3" p="4">
              <Text textStyle="sm" color="fg.muted">
                Loading run…
              </Text>
            </Box>
          }
        >
          <Show
            when={detail()}
            fallback={
              <Box
                borderWidth="1px"
                borderColor="border"
                borderRadius="l3"
                p="4"
              >
                <Text textStyle="sm" color="fg.muted">
                  This UMAP run could not be loaded.
                </Text>
                <Box mt="3">
                  <Link href="/umap">Back to UMAP</Link>
                </Box>
              </Box>
            }
          >
            {(result) => {
              // An accessor: this callback runs once, and the run is reread.
              const meta = () => result().meta;
              return (
                <Stack gap="4">
                  <Grid
                    gridTemplateColumns={{
                      base: "1fr",
                      xl: "minmax(0, 1.9fr) minmax(320px, 1fr)",
                    }}
                    gap="4"
                    alignItems="start"
                  >
                    <UmapRunCanvasCard
                      dims={meta().dims}
                      pointsCount={result().points.length}
                      busy={busy()}
                      onRefresh={refreshPoints}
                      onDelete={handleDelete}
                      setCanvasContainerEl={setCanvasContainerEl}
                      setCanvasEl={setCanvasEl}
                    />

                    <Stack gap="3">
                      <UmapRunMetadataCard meta={meta()} />
                      <UmapRunParamsCard
                        paramEntries={getParamEntries(meta().params)}
                      />
                    </Stack>
                  </Grid>

                  <UmapRunRegionsCard
                    runId={meta().id}
                    regions={meta().regions}
                    busy={regeneratingRegions()}
                    onRegenerate={handleRegenerateRegions}
                  />
                </Stack>
              );
            }}
          </Show>
        </Suspense>
      </Container>
    </Box>
  );
};

export default UmapDetail;
