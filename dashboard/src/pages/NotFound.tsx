/** The page for an address the route map does not have. */

import { ButtonLink, EmptyNote, PageTop } from "../kit";
import { usePageTitle } from "../shell/usePageTitle";

export default function NotFound() {
  usePageTitle("notFound");
  return (
    <>
      <PageTop crumbs={[{ label: "Home", to: "/" }, { label: "not here" }]} title="Not here" small />
      <EmptyNote title="There is no page at this address." action={<ButtonLink small to="/">Back to your minds</ButtonLink>}>
        It may have moved, or the address may be mistyped.
      </EmptyNote>
    </>
  );
}
