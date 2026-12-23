import { QRCodeSVG } from "qrcode.react";
import { Button } from "./Button";
import styles from "./DevicesPage.module.css";
import type { Settings } from "./settings";
import { store } from "./store";

/** The code that pairs a device, and the way to unpair them all. */
export function DevicesPage({ settings: { pairing } }: { settings: Settings }) {
  if (pairing.state === "asking") return null;
  if (pairing.state === "failed") {
    return (
      <p role="alert" className={styles.error}>
        {pairing.message}
      </p>
    );
  }
  const { code } = pairing;
  if (code === null) {
    return (
      <p className={styles.description}>
        Devices can’t connect. To let them, start urd with{" "}
        <code>--remote-port 17841</code> and open Settings again.
      </p>
    );
  }
  const { host } = new URL(code);
  return (
    <ul className={styles.rows}>
      <li>
        <div>
          Pairing Code
          <p className={styles.description}>
            Scan this with Ur on a device on the same network. Anyone who has it
            can run agents on this computer.
          </p>
          <p className={styles.description}>{host}</p>
        </div>
        <QRCodeSVG
          className={styles.code}
          value={code}
          marginSize={4}
          role="img"
          aria-label={`Pairing code for ${host}`}
        />
      </li>
      <li>
        <div>
          Unpair All Devices
          <p className={styles.description}>
            Disconnects every device and replaces the code.
          </p>
        </div>
        <Button onClick={() => store.showUnpair()}>Unpair…</Button>
      </li>
    </ul>
  );
}
