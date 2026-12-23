import { handleMcp } from '@/server/http';

export const maxDuration = 60;
const handler = (req: Request) => handleMcp(req);
export { handler as GET, handler as POST, handler as DELETE, handler as OPTIONS };
