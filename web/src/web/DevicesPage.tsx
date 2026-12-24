import { QRCodeSVG } from "qrcode.react";
import type { Sharing } from "../shared/api";
import { Button } from "./Button";
import styles from "./DevicesPage.module.css";
import type { Pairing, Settings } from "./settings";
import { store } from "./store";

/** The network other devices can open the page on. */
function SharingRow({
  sharing: { address, url, networks },
}: {
  sharing: Sharing;
}) {
  const away =
    address !== null &&
    !networks.some((network) => network.address === address);
  return (
    <li>
      <div>
        Open in a Browser
        <p className={styles.description}>
          {url === null
            ? "Use Ur in the browser of a device on the network you choose. "
            : `On the other device, go to ${url}. `}
          Anyone on that network can then run agents on this computer.
        </p>
      </div>
      <select
        aria-label="Network"
        className={styles.network}
        value={address ?? ""}
        onChange={(event) => void store.share(event.target.value || null)}
      >
        <option value="">Off</option>
        {networks.map((network) => (
          <option key={network.address} value={network.address}>
            {network.vpn ? "VPN" : "Local Network"} · {network.address}
          </option>
        ))}
        {away && <option value={address}>Not Connected · {address}</option>}
      </select>
    </li>
  );
}

/** The code that pairs a device with the app, and the way to unpair them all. */
function PairingRows({ pairing }: { pairing: Pairing }) {
  if (pairing.state === "asking") return null;
  if (pairing.state === "failed") {
    return (
      <li>
        <div>
          Pairing Code
          <p role="alert" className={styles.error}>
            {pairing.message}
          </p>
        </div>
      </li>
    );
  }
  const { code } = pairing;
  if (code === null) {
    return (
      <li>
        <div>
          Pairing Code
          <p className={styles.description}>
            The Ur app can’t connect. To let it, start urd with{" "}
            <code>--remote-port 17841</code> and open Settings again.
          </p>
        </div>
      </li>
    );
  }
  const { host } = new URL(code);
  return (
    <>
      <li>
        <div>
          Pairing Code
          <p className={styles.description}>
            Scan this with the Ur app on a device on the same network. Anyone
            who has it can run agents on this computer.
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
    </>
  );
}

/** The ways to use Ur from other devices. */
export function DevicesPage({
  settings: { pairing, sharing },
}: {
  settings: Settings;
}) {
  return (
    <ul className={styles.rows}>
      {sharing && <SharingRow sharing={sharing} />}
      <PairingRows pairing={pairing} />
    </ul>
  );
}
