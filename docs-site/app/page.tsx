import DocPage, { docMetadata } from "@/components/DocPage";
import { findPage } from "@/lib/nav";

const home = findPage([])!;

export const generateMetadata = () => docMetadata(home);

export default function Home() {
  return <DocPage page={home} />;
}
