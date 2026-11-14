import { useEffect, useState } from "react";
import { useDataLayer } from "../../auth/provider";
import type {
  FailedUploadRow,
  MySubmissionRow,
  PhotoUploadRow,
} from "../../db";

export type SourcesState =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      mine: MySubmissionRow[];
      failed: FailedUploadRow[];
      photos: PhotoUploadRow[];
    };

interface Partial3 {
  mine: MySubmissionRow[] | null;
  failed: FailedUploadRow[] | null;
  photos: PhotoUploadRow[] | null;
}

/**
 * Live local data of "My submissions": the buyer's rows, the failed uploads and the
 * photo queue. Ready only once all three have called back. Local data only.
 */
export function useSubmissionSources(): SourcesState {
  const layer = useDataLayer();
  const [state, setState] = useState<SourcesState>({ status: "loading" });

  useEffect(() => {
    if (!layer) {
      setState({ status: "error" });
      return;
    }
    setState({ status: "loading" });
    let alive = true;
    const got: Partial3 = { mine: null, failed: null, photos: null };
    const unsubs: (() => void)[] = [];
    const publish = () => {
      if (!alive) return;
      if (got.mine && got.failed && got.photos) {
        setState({
          status: "ready",
          mine: got.mine,
          failed: got.failed,
          photos: got.photos,
        });
      }
    };
    try {
      unsubs.push(
        layer.submissions.watchMine((rows) => {
          got.mine = rows;
          publish();
        }),
      );
      unsubs.push(
        layer.failedUploads.watch((rows) => {
          got.failed = rows;
          publish();
        }),
      );
      unsubs.push(
        layer.photoUploads.watch((rows) => {
          got.photos = rows;
          publish();
        }),
      );
    } catch {
      alive = false;
      for (const u of unsubs) u();
      setState({ status: "error" });
      return;
    }
    return () => {
      alive = false;
      for (const u of unsubs) u();
    };
  }, [layer]);

  return state;
}
