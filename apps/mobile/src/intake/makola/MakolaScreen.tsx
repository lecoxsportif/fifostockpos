import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler, StyleSheet, View } from "react-native";
import { useDataLayer } from "../../auth/provider";
import { Alert, Button, Screen } from "../../auth/ui";
import {
  deletePhotoFile,
  LiveCamera,
  photoFileExists,
  type LivePhotoResult,
} from "../../components/LiveCamera";
import type { Item } from "../../db/data-layer";
import { parseGhs } from "../../money/ghs";
import { SearchStep } from "../melchior/SearchStep";
import { checkQuantity } from "../melchior/validate";
import { MakolaForm, SAVE_FAILED, type FormErrors } from "./MakolaForm";

type Step = "camera" | "form" | "search";

const PHOTO_GONE = "The photo is no longer on this phone. Take it again.";
const START_FAILED = "Could not start. Try again.";

function leave() {
  if (router.canGoBack()) router.back();
  else router.replace("/intake");
}

/**
 * Makola intake: camera first, then the form. The steps are local state; nothing is
 * persisted before a successful save. A killed app on the form leaves the photo file
 * behind (#136 cleans it up) and the next visit starts at the camera again.
 */
export function MakolaScreen() {
  const layer = useDataLayer();
  const [step, setStep] = useState<Step>("camera");
  const [photo, setPhoto] = useState<LivePhotoResult | null>(null);
  const [item, setItem] = useState<Item | null>(null);
  const [quantity, setQuantity] = useState("");
  const [total, setTotal] = useState("");
  const [errors, setErrors] = useState<FormErrors>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const alive = useRef(true);
  const saved = useRef(false);
  const busy = useRef(false);
  /** The accepted photo, for the unmount clean-up. */
  const photoRef = useRef<LivePhotoResult | null>(null);
  /** One submission id per visit, made when the first photo is accepted. */
  const submissionId = useRef<string | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // Leaving without a save deletes the photo. While a save is in flight the
      // save decides: submit() deletes the file if the save does not happen.
      if (!saved.current && !busy.current && photoRef.current)
        deletePhotoFile(photoRef.current.path);
    };
  }, []);

  // Hardware Back is ignored while a save is in flight; otherwise it leaves as usual.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener(
        "hardwareBackPress",
        () => busy.current,
      );
      return () => sub.remove();
    }, []),
  );

  if (!layer) {
    return (
      <Screen>
        <Alert>Intake is not available. Sign out and sign in again.</Alert>
        <Button title="Back" secondary onPress={leave} />
      </Screen>
    );
  }

  const setPhotoBoth = (next: LivePhotoResult | null) => {
    photoRef.current = next;
    setPhoto(next);
  };

  const onAccept = async (result: LivePhotoResult) => {
    try {
      if (submissionId.current === null)
        submissionId.current = await layer.newId();
    } catch {
      deletePhotoFile(result.path);
      if (alive.current) setAlert(START_FAILED);
      return;
    }
    if (!alive.current) {
      deletePhotoFile(result.path);
      return;
    }
    const old = photoRef.current;
    if (old && old.path !== result.path) deletePhotoFile(old.path);
    setPhotoBoth(result);
    setAlert(null);
    setStep("form");
  };

  const cancelPhoto = () => {
    // The camera of a retake keeps the old photo; the first camera leaves.
    if (photoRef.current) setStep("form");
    else leave();
  };

  const cancelForm = () => {
    if (busy.current) return; // saving: stay on the form
    if (photoRef.current) deletePhotoFile(photoRef.current.path);
    setPhotoBoth(null);
    leave();
  };

  const submit = async () => {
    if (busy.current) return;
    const next: FormErrors = {};
    if (!item) next.item = "Choose the item";
    const q = checkQuantity(quantity);
    if (!q.ok) next.quantity = q.error;
    const t = parseGhs(total, "total paid");
    if (!t.ok) next.total = t.error;
    const current = photoRef.current;
    const id = submissionId.current;
    if (!item || !q.ok || !t.ok) {
      setErrors(next);
      return;
    }
    if (!current || id === null) {
      setStep("camera");
      return;
    }
    busy.current = true;
    setErrors({});
    setAlert(null);
    setSaving(true);
    const release = () => {
      busy.current = false;
      if (alive.current) setSaving(false);
    };
    try {
      if (!photoFileExists(current.path)) {
        setPhotoBoth(null);
        release();
        setAlert(PHOTO_GONE);
        setStep("camera");
        return;
      }
      const fresh = await layer.items.get(item.id);
      if (!alive.current) {
        // The screen went away before the save started: no save, no photo.
        busy.current = false;
        deletePhotoFile(current.path);
        return;
      }
      if (!fresh || !fresh.active) {
        release();
        setAlert(`"${item.name}" is not active any more. Choose another item.`);
        setItem(null);
        return;
      }
      await layer.submissions.recordMakola({
        id,
        itemId: item.id,
        quantity: q.value,
        totalPaid: t.pesewas,
        photo: {
          path: current.path,
          capturedAt: current.capturedAt,
          gps: current.gps,
        },
      });
      // From here the photo queue owns the file.
      saved.current = true;
      if (alive.current)
        router.dismissTo({ pathname: "/intake", params: { saved: "1" } });
    } catch {
      release();
      // Left while saving and the save failed: nothing will use the file.
      if (alive.current) setAlert(SAVE_FAILED);
      else deletePhotoFile(current.path);
    }
  };

  if (step === "camera") {
    return (
      <View style={local.fill}>
        <LiveCamera onAccept={(r) => void onAccept(r)} onCancel={cancelPhoto} />
        {alert ? (
          <View style={local.overlay}>
            <Alert>{alert}</Alert>
          </View>
        ) : null}
      </View>
    );
  }
  if (step === "search") {
    return (
      <SearchStep
        layer={layer}
        onPick={(picked) => {
          setItem(picked);
          setErrors((e) => ({ ...e, item: undefined }));
          setAlert(null);
          setStep("form");
        }}
        onBack={() => setStep("form")}
      />
    );
  }
  if (!photo) return null; // not reachable: the form is only shown with a photo
  const edit =
    (set: (v: string) => void, field: keyof FormErrors) => (v: string) => {
      set(v);
      setErrors((e) => ({ ...e, [field]: undefined }));
    };
  return (
    <MakolaForm
      photoUri={photo.path}
      hasGps={photo.gps !== null}
      item={item}
      quantity={quantity}
      total={total}
      errors={errors}
      alert={alert}
      saving={saving}
      onQuantity={edit(setQuantity, "quantity")}
      onTotal={edit(setTotal, "total")}
      onRetake={() => setStep("camera")}
      onChooseItem={() => setStep("search")}
      onSubmit={() => void submit()}
      onCancel={cancelForm}
    />
  );
}

const local = StyleSheet.create({
  fill: { flex: 1 },
  overlay: { position: "absolute", top: 48, left: 16, right: 16 },
});
