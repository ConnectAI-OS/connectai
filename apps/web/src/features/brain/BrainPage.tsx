/**
 * BrainPage (M5b): the "it already gets my business" proof surface (design-brief
 * 11). Tabs for Entities and Summaries over the M5b brain read routes.
 *
 *   - Entities: the derived entities (derived labels + kind + breadcrumb). Click
 *     an entity to open its detail: its currently-valid facts + one-hop links +
 *     breadcrumbs (routed server-side through the M2 get_entity tool body, so the
 *     brain view reads the same typed tool body the loop reads).
 *   - Summaries: recent Summary.summaryText + breadcrumbs.
 *
 * PRIVACY: every value is a derived label, a derived statement, a derived
 * summary, or a breadcrumb link. NO raw body / subject / name / address.
 *
 * No em dashes (CLAUDE.md).
 */

import { useState } from "react";
import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Paper from "@mui/material/Paper";
import Tabs from "@mui/material/Tabs";
import Tab from "@mui/material/Tab";
import Chip from "@mui/material/Chip";
import Button from "@mui/material/Button";
import Skeleton from "@mui/material/Skeleton";
import Divider from "@mui/material/Divider";

import { useAsync } from "@/hooks/useAsync";
import ViewSourceLink from "@/components/ViewSourceLink";
import {
  listBrainEntities,
  listBrainSummaries,
  getBrainEntity,
} from "@/services/generated/api-client";
import { palette } from "@/theme";

function EntityDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const { data, loading } = useAsync((signal) => getBrainEntity({ id }, { signal }), [id]);

  if (loading) {
    return (
      <Paper sx={{ p: 3 }}>
        <Skeleton variant="text" width="40%" />
        <Skeleton variant="text" width="80%" />
      </Paper>
    );
  }

  if (!data || data.notFound) {
    return (
      <Paper sx={{ p: 3 }} data-testid="entity-not-found">
        <Button size="small" onClick={onBack} sx={{ mb: 1 }}>
          Back
        </Button>
        <Typography variant="body2" sx={{ color: palette.text.tertiary }}>
          That entity is no longer on record.
        </Typography>
      </Paper>
    );
  }

  return (
    <Paper sx={{ p: 3 }} data-testid={`entity-detail-${data.entity.id}`}>
      <Button size="small" onClick={onBack} sx={{ mb: 1 }} data-testid="entity-back">
        Back
      </Button>
      <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1 }}>
        <Typography variant="h6" sx={{ fontWeight: 600 }}>
          {data.entity.label}
        </Typography>
        <Chip size="small" label={data.entity.kind} sx={{ borderRadius: 1 }} />
        <Box sx={{ flexGrow: 1 }} />
        <ViewSourceLink breadcrumb={data.entity.breadcrumb} />
      </Stack>

      <Typography variant="overline" sx={{ color: palette.text.tertiary, fontWeight: 700 }}>
        Currently-valid facts
      </Typography>
      {data.facts.length === 0 ? (
        <Typography variant="body2" sx={{ color: palette.text.tertiary, mb: 2 }}>
          No current facts on record.
        </Typography>
      ) : (
        <Stack spacing={1} sx={{ mt: 1, mb: 2 }}>
          {data.facts.map((f) => (
            <Box key={f.id}>
              <Typography variant="body2" sx={{ color: palette.text.secondary }}>
                {f.statement}
              </Typography>
              <ViewSourceLink breadcrumb={f.breadcrumb} />
            </Box>
          ))}
        </Stack>
      )}

      {data.links.length > 0 ? (
        <>
          <Divider sx={{ my: 2 }} />
          <Typography variant="overline" sx={{ color: palette.text.tertiary, fontWeight: 700 }}>
            Related
          </Typography>
          <Stack direction="row" spacing={1} sx={{ mt: 1 }} flexWrap="wrap" useFlexGap>
            {data.links.map((l, i) => (
              <Chip
                key={i}
                size="small"
                label={`${l.direction === "out" ? "->" : "<-"} ${l.kind}`}
                sx={{ borderRadius: 1 }}
              />
            ))}
          </Stack>
        </>
      ) : null}
    </Paper>
  );
}

function EntitiesTab() {
  const { data, loading } = useAsync((signal) => listBrainEntities({ signal }), []);
  const [selected, setSelected] = useState<string | null>(null);

  if (selected) {
    return <EntityDetail id={selected} onBack={() => setSelected(null)} />;
  }

  if (loading) {
    return (
      <Stack spacing={1}>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} variant="rounded" height={48} />
        ))}
      </Stack>
    );
  }

  const entities = data?.entities ?? [];
  if (entities.length === 0) {
    return (
      <Typography variant="body2" sx={{ color: palette.text.tertiary }} data-testid="brain-entities-empty">
        No entities yet. Connect a source and ConnectAI starts resolving people,
        companies, and projects.
      </Typography>
    );
  }

  return (
    <Stack spacing={1} data-testid="brain-entities">
      {entities.map((e) => (
        <Paper
          key={e.id}
          sx={{ p: 2, display: "flex", alignItems: "center", gap: 1, cursor: "pointer" }}
          onClick={() => setSelected(e.id)}
          data-testid={`entity-${e.id}`}
        >
          <Typography variant="body1" sx={{ fontWeight: 600 }}>
            {e.label}
          </Typography>
          <Chip size="small" label={e.kind} sx={{ borderRadius: 1 }} />
          <Box sx={{ flexGrow: 1 }} />
          <Typography variant="caption" sx={{ color: palette.accent.main, fontWeight: 600 }}>
            View
          </Typography>
        </Paper>
      ))}
    </Stack>
  );
}

function SummariesTab() {
  const { data, loading } = useAsync((signal) => listBrainSummaries({ signal }), []);

  if (loading) {
    return (
      <Stack spacing={1}>
        {[0, 1].map((i) => (
          <Skeleton key={i} variant="rounded" height={64} />
        ))}
      </Stack>
    );
  }

  const summaries = data?.summaries ?? [];
  if (summaries.length === 0) {
    return (
      <Typography variant="body2" sx={{ color: palette.text.tertiary }} data-testid="brain-summaries-empty">
        No summaries yet.
      </Typography>
    );
  }

  return (
    <Stack spacing={1} data-testid="brain-summaries">
      {summaries.map((s) => (
        <Paper key={s.id} sx={{ p: 2 }}>
          <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 0.5 }}>
            <Chip size="small" label={s.granularity} sx={{ borderRadius: 1 }} />
            <Box sx={{ flexGrow: 1 }} />
            <ViewSourceLink breadcrumb={s.breadcrumbs} />
          </Stack>
          <Typography variant="body2" sx={{ color: palette.text.secondary }}>
            {s.summaryText}
          </Typography>
        </Paper>
      ))}
    </Stack>
  );
}

export default function BrainPage() {
  const [tab, setTab] = useState(0);

  return (
    <Box>
      <Typography variant="h4" sx={{ fontWeight: 700, mb: 1 }}>
        Brain
      </Typography>
      <Typography variant="body1" sx={{ color: palette.text.secondary, mb: 2 }}>
        The derived company brain: entities, facts, and summaries, each traceable
        to its source. This is what ConnectAI knows about your business.
      </Typography>

      <Tabs value={tab} onChange={(_, v) => setTab(v as number)} sx={{ mb: 3 }}>
        <Tab label="Entities" data-testid="brain-tab-entities" />
        <Tab label="Summaries" data-testid="brain-tab-summaries" />
      </Tabs>

      {tab === 0 ? <EntitiesTab /> : <SummariesTab />}
    </Box>
  );
}
