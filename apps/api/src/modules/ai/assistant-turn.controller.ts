import { Body, Controller, ForbiddenException, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, type AuthenticatedRequest } from '../../common/auth.guard';
import { AssistantTurnService } from './assistant-turn.service';
import { configureDeepSeek, personalConnections } from './assistant-connections';
import { desktopAuthorization } from './xiaojiu-project';
import { portalProject } from './xiaojiu-portal';

function confirmedProjectLogin(r: AuthenticatedRequest) {
  const origin = r.headers.origin;
  const allowed = (process.env.CORS_ORIGINS ?? '').split(',').map(item => item.trim());
  if (!r.authSession?.id || r.authSession.userId !== r.user.id || r.authSession.studentId ||
      r.user.status !== 'active' || !['parent', 'admin'].includes(r.user.role) ||
      typeof origin !== 'string' || !/^https:\/\/[^/]+$/.test(origin) || !allowed.includes(origin) ||
      r.headers['x-study-actor'] !== r.user.id || r.headers['x-study-project'] !== 'confirm-project' ||
      !desktopAuthorization(r.user.id)?.httpsProject) throw new ForbiddenException('请核对本人的 HTTPS 项目配对和本轮确认');
  return r.authSession.id;
}

function localDesktop(r: AuthenticatedRequest) {
  const names = ['127.0.0.1', 'localhost', '[::1]'];
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(r.socket.remoteAddress ?? '') ||
      !names.includes(r.hostname) || Object.keys(r.headers).some(name =>
        name === 'forwarded' || name === 'x-real-ip' || name.startsWith('x-forwarded-'))) return false;
  try {
    if (!r.headers.origin) return true;
    const origin = new URL(r.headers.origin);
    return names.includes(origin.hostname) && ['http:', 'https:'].includes(origin.protocol);
  } catch { return false; }
}

@UseGuards(AuthGuard)
@Controller('ai/assistant')
export class AssistantTurnController {
  constructor(private readonly turns:AssistantTurnService){}
  @Get('connections')
  connections(@Req() r: AuthenticatedRequest) {
    if (r.user.role === 'student') throw new ForbiddenException();
    return personalConnections(r.user.id, localDesktop(r));
  }
  @Post('connections/deepseek')
  deepseek(@Req() r: AuthenticatedRequest, @Body() body: unknown) {
    if (r.user.role === 'student' || r.headers['x-study-actor'] !== r.user.id) throw new ForbiddenException('请核对当前登录身份');
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(r.socket.remoteAddress ?? '') &&
      ['localhost', '127.0.0.1', '[::1]'].includes(r.hostname) && !r.headers['x-forwarded-for'] && !r.headers.forwarded;
    if (!local && !r.secure) throw new ForbiddenException('请通过 HTTPS 或本机连接设置个人密钥');
    return configureDeepSeek(r.user.id, body);
  }
  @Get('history') history(@Req() r:AuthenticatedRequest,@Query() q:unknown){return this.turns.history(r.user,q);}
  @Get('sessions/:sessionId/context') context(@Req() r:AuthenticatedRequest,@Param('sessionId') id:string){return this.turns.context(r.user,id);}
  @Get('sessions/:sessionId/messages/page') page(@Req() r:AuthenticatedRequest,@Param('sessionId') id:string,@Query() q:unknown){return this.turns.page(r.user,id,q);}
  @Get('sessions/:sessionId/turns') list(@Req() r:AuthenticatedRequest,@Param('sessionId') id:string,@Query() q:unknown){return this.turns.list(r.user,id,q);}
  @Get('sessions/:sessionId/turns/:id') get(@Req() r:AuthenticatedRequest,@Param('sessionId') sessionId:string,@Param('id') id:string){return this.turns.get(r.user,sessionId,id);}
  @Post('sessions/:sessionId/quick-questions') quick(@Req() r:AuthenticatedRequest,@Param('sessionId') id:string,@Body() body:unknown){
    return this.turns.quickQuestion(r.user,id,body);
  }
  @Post('sessions/:sessionId/turns') create(@Req() r:AuthenticatedRequest,@Param('sessionId') id:string,@Body() body:unknown){
    const local = localDesktop(r);
    const remote = !local && body && typeof body === 'object' && 'modelId' in body && body.modelId === portalProject;
    return this.turns.create(r.user,id,body,r.authSession,false,local,remote ? confirmedProjectLogin(r) : undefined);
  }
  @Post('sessions/:sessionId/turns/:id/cancel') cancel(@Req() r:AuthenticatedRequest,@Param('sessionId') s:string,@Param('id') id:string,@Body() body:unknown){return this.turns.control(r.user,s,id,'cancel',body);}
  @Post('sessions/:sessionId/turns/:id/retry') retry(@Req() r:AuthenticatedRequest,@Param('sessionId') s:string,@Param('id') id:string,@Body() body:unknown){return this.turns.control(r.user,s,id,'retry',body);}
}
