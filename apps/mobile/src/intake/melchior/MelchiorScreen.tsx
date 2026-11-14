import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Text } from "react-native";
import { useDataLayer } from "../../auth/provider";
import { Alert, Button, Heading, Screen, styles } from "../../auth/ui";
import { BarcodeScanner } from "../../components/BarcodeScanner";
import type { Item } from "../../db/data-layer";
import { ItemForm, type FormIds, type FormTarget } from "./ItemForm";
import { SearchStep } from "./SearchStep";

const FORMATS = ["ean-13", "ean-8", "upc-a", "upc-e", "code-128"] as const;

type Step =
  | { kind: "scanner" }
  | { kind: "start" }
  | { kind: "blank" }
  | { kind: "lookupFailed" }
  | { kind: "notFound"; barcode: string }
  | { kind: "inactive"; item: Item }
  | { kind: "search"; prev: Step }
  | { kind: "form"; target: FormTarget; ids: FormIds; notice: string | null };

function leave() {
  if (router.canGoBack()) router.back();
  else router.replace("/intake");
}

export function MelchiorScreen() {
  const layer = useDataLayer();
  const [step, setStep] = useState<Step>({ kind: "scanner" });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  if (!layer) {
    return (
      <Screen>
        <Alert>Intake is not available. Sign out and sign in again.</Alert>
        <Button title="Back" secondary onPress={leave} />
      </Screen>
    );
  }

  const scanner = () => setStep({ kind: "scanner" });
  const search = () => setStep((prev) => ({ kind: "search", prev }));

  /** One id for the submission, plus one for a new item, made once per form. */
  const openForm = async (target: FormTarget) => {
    try {
      const submissionId = await layer.newId();
      const itemId = target.kind === "new" ? await layer.newId() : null;
      if (alive.current)
        setStep({
          kind: "form",
          target,
          ids: { submissionId, itemId },
          notice: null,
        });
    } catch {
      if (alive.current) setStep({ kind: "lookupFailed" });
    }
  };

  const onScan = async ({ value }: { value: string }) => {
    if (value.trim() === "") {
      setStep({ kind: "blank" });
      return;
    }
    try {
      const item = await layer.items.findByBarcode(value);
      if (!alive.current) return;
      if (!item) setStep({ kind: "notFound", barcode: value });
      else if (!item.active) setStep({ kind: "inactive", item });
      else await openForm({ kind: "known", item });
    } catch {
      if (alive.current) setStep({ kind: "lookupFailed" });
    }
  };

  switch (step.kind) {
    case "scanner":
      return (
        <BarcodeScanner
          formats={[...FORMATS]}
          onScan={onScan}
          onClose={() => setStep({ kind: "start" })}
        />
      );
    case "start":
      return (
        <Screen>
          <Heading>Melchior</Heading>
          <Text style={styles.sub}>Scan a barcode or search for the item</Text>
          <Button title="Scan barcode" onPress={scanner} />
          <Button title="Search by name" secondary onPress={search} />
          <Button title="Back" secondary onPress={leave} />
        </Screen>
      );
    case "blank":
      return (
        <Screen>
          <Alert>That barcode cannot be used. Scan another one.</Alert>
          <Button title="Scan barcode" onPress={scanner} />
          <Button title="Back" secondary onPress={leave} />
        </Screen>
      );
    case "lookupFailed":
      return (
        <Screen>
          <Alert>Could not look up that barcode. Try again.</Alert>
          <Button title="Scan again" onPress={scanner} />
          <Button title="Back" secondary onPress={leave} />
        </Screen>
      );
    case "notFound":
      return (
        <Screen>
          <Text style={styles.sub}>
            {`No item has the barcode ${step.barcode}.`}
          </Text>
          <Button
            title="Create item"
            onPress={() =>
              void openForm({ kind: "new", barcode: step.barcode })
            }
          />
          <Button title="Scan again" secondary onPress={scanner} />
          <Button title="Search by name" secondary onPress={search} />
        </Screen>
      );
    case "inactive":
      return (
        <Screen>
          <Alert>
            {`"${step.item.name}" is not active any more. Ask the Admin to turn it on again.`}
          </Alert>
          <Button title="Scan again" onPress={scanner} />
          <Button title="Search by name" secondary onPress={search} />
        </Screen>
      );
    case "search":
      return (
        <SearchStep
          layer={layer}
          onPick={(item) => void openForm({ kind: "known", item })}
          onBack={() => setStep(step.prev)}
        />
      );
    case "form":
      return (
        <ItemForm
          key={step.ids.submissionId}
          layer={layer}
          target={step.target}
          ids={step.ids}
          notice={step.notice}
          onScanAnother={scanner}
          onClash={(item) => {
            if (!item.active) setStep({ kind: "inactive", item });
            else
              setStep({
                ...step,
                target: { kind: "known", item },
                notice: `This barcode was just added as "${item.name}". Check the details and submit again.`,
              });
          }}
          onSaved={() =>
            router.dismissTo({ pathname: "/intake", params: { saved: "1" } })
          }
        />
      );
  }
}
