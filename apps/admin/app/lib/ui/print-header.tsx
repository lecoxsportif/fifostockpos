/** The title and date line of a printout: hidden on screen, shown by the print CSS. */
export function PrintHeader({ title, line }: { title: string; line: string }) {
  return (
    <div className="print-only">
      <p className="print-title">{title}</p>
      <p>{line}</p>
    </div>
  );
}
