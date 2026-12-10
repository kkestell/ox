import { QRCodeSVG } from "qrcode.react";
import { useId, useState } from "react";
import { Button } from "./Button.tsx";
import type { Link } from "./connection.ts";
import { Confirmation, Modal } from "./Dialog.tsx";
import styles from "./SettingsDialog.module.css";
import { canRemoveOpenRouter, canSaveOpenRouter, type OpenRouterReading, type PairingReading } from "./store.ts";

type Props = {
  reading: OpenRouterReading;
  pairing: PairingReading;
  link: Link;
  onSave: (key: string) => void;
  onRemove: () => void;
  onUnpair: () => void;
  onClose: () => void;
};

export function SettingsDialog({ reading, pairing, link, onSave, onRemove, onUnpair, onClose }: Props) {
  const openrouterHeading = useId();
  const pairingHeading = useId();
  const [confirming, setConfirming] = useState(false);
  const saved = reading.status === "removing" || (reading.status === "ready" && reading.key_set);
  return (
    <>
      <Modal kind="settings" title="Settings" onClose={onClose}>
        <section className={styles.section} aria-labelledby={openrouterHeading}>
          <h3 id={openrouterHeading}>OpenRouter</h3>
          {reading.status === "saving" || (reading.status === "ready" && !reading.key_set) ? (
            <KeyEntry reading={reading} link={link} onSave={onSave} />
          ) : (
            <>
              {reading.status === "loading" && <Loading />}
              {saved && (
                <div className={styles.field}>
                  <span>API Key</span>
                  <span role="status" aria-label="Key saved" className={styles.mask}>
                    ••••••••
                  </span>
                </div>
              )}
              <ErrorMessage reading={reading} />
              {saved && (
                <div className={styles.actions}>
                  <Button variant="destructive" disabled={!canRemoveOpenRouter(reading, link)} onClick={onRemove}>
                    Remove
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
        <section className={styles.section} aria-labelledby={pairingHeading}>
          <h3 id={pairingHeading}>Pairing</h3>
          {pairing.status === "loading" && <Loading />}
          {pairing.status === "off" && (
            <p>
              Pairing is off. Set <code>remote_port</code> in Ox’s configuration, then restart oxd.
            </p>
          )}
          {pairing.status === "ready" && (
            <>
              <QRCodeSVG
                className={styles.qr}
                value={pairing.code}
                marginSize={4}
                role="img"
                aria-label={`QR code for ${pairing.address}`}
              />
              <div className={styles.address}>
                Address: <span>{pairing.address}</span>
              </div>
              <p>Scan this code with an Ox client on another device. Anyone who scans it can use Ox on this Mac.</p>
              <Button variant="destructive" disabled={link !== "connected"} onClick={() => setConfirming(true)}>
                Unpair All Devices…
              </Button>
            </>
          )}
          <ErrorMessage reading={pairing} />
        </section>
        <div className={styles.actions}>
          <Button autoFocus onClick={onClose}>
            Done
          </Button>
        </div>
      </Modal>
      {confirming && pairing.status === "ready" && (
        <Confirmation
          title="Unpair all devices?"
          message="Every device is disconnected and stays out until it scans the new code."
          action="Unpair"
          destructive
          onConfirm={onUnpair}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  );
}

function Loading() {
  return (
    <div role="status" className={styles.status}>
      Loading…
    </div>
  );
}

function ErrorMessage({ reading }: { reading: OpenRouterReading | PairingReading }) {
  return (
    "error" in reading &&
    reading.error !== undefined && (
      <div role="alert" className={styles.error}>
        {reading.error}
      </div>
    )
  );
}

function KeyEntry({ reading, link, onSave }: Pick<Props, "reading" | "link" | "onSave">) {
  const field = useId();
  const [key, setKey] = useState("");
  const canSave = canSaveOpenRouter(reading, link, key);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) onSave(key);
      }}
    >
      <div className={styles.field}>
        <label htmlFor={field}>API Key</label>
        <input
          className={styles.input}
          id={field}
          type="password"
          placeholder="sk-or-v1-…"
          value={key}
          disabled={reading.status === "saving"}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => setKey(event.target.value)}
        />
      </div>
      <ErrorMessage reading={reading} />
      <div className={styles.actions}>
        <Button type="submit" variant="prominent" disabled={!canSave}>
          Save
        </Button>
      </div>
    </form>
  );
}
