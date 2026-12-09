/**
 * The server name a page tool's provenance envelope carries, and the label of the page's skills.
 *
 * Deliberately not the page's URL, even though that would be more informative: the envelope's content
 * reaches the model, and a URL is attacker-influenced text on a shared surface. The page is identified
 * as a page; which page it was is in the conversation's own record.
 *
 * A module of its own so the tripwire can name it without importing the page tools, which import the tool
 * envelope, which imports the tripwire.
 */
export const BROWSER_TOOL_SERVER = 'the-page'
