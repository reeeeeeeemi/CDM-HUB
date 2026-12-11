import { redirect } from "next/navigation";

import { Hub, NotYet, readViewer } from "../hub";
import "../login/login.css";

/** L'onglet Agenda : le même hub que l'accueil, ouvert sur le calendrier. */
export default async function Page() {
  const viewer = await readViewer();

  if (!viewer) redirect("/login");
  if (!viewer.isMember) return <NotYet viewer={viewer} />;

  return <Hub viewer={viewer} view="cal" />;
}
