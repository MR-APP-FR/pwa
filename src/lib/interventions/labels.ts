export function maintenanceTicketText(row: {
  pannes_autre: string | null;
  description: string;
  sujet_names?: string[];
  review_reason?: string | null;
}): string {
  const text = row.pannes_autre?.trim() || row.description.trim();
  const subject = row.sujet_names?.join(', ');
  const heading = subject && subject !== text ? [subject, text].join(' · ') : text;
  return row.review_reason && !heading.includes(row.review_reason)
    ? [heading, row.review_reason].join(' · ') : heading;
}
