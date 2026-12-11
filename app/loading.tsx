import TabSkeleton from "./tab-skeleton";
import "./tab-skeleton.css";

/** Affiché aussitôt pendant que le serveur prépare la page demandée. */
export default function Loading() {
  return <TabSkeleton />;
}
