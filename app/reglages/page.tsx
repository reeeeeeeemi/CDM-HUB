import { permanentRedirect } from "next/navigation";

/** Les Réglages sont devenus l'onglet Moi : les anciens liens y mènent. */
export default function Page() {
  permanentRedirect("/moi");
}
