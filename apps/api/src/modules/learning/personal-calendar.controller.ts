import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, type AuthenticatedRequest } from '../../common/auth.guard';
import { PersonalCalendarService } from './personal-calendar.service';

@UseGuards(AuthGuard)
@Controller('learning/studio/personal-calendar')
export class PersonalCalendarController {
  constructor(private readonly service:PersonalCalendarService) {}
  @Get() read(@Req() req:AuthenticatedRequest) { return this.service.read(req.user); }
  @Get('export') export(@Req() req:AuthenticatedRequest) { return this.service.exportCalendar(req.user); }
  @Post('preview') preview(@Req() req:AuthenticatedRequest,@Body() body:unknown) { return this.service.preview(req.user,body); }
  @Post('confirm') confirm(@Req() req:AuthenticatedRequest,@Body() body:unknown) { return this.service.confirm(req.user,body); }
  @Post('move-preview') movePreview(@Req() req:AuthenticatedRequest,@Body() body:unknown) { return this.service.movePreview(req.user,body); }
  @Post('move') move(@Req() req:AuthenticatedRequest,@Body() body:unknown) { return this.service.move(req.user,body); }
  @Post('status') status(@Req() req:AuthenticatedRequest,@Body() body:unknown) { return this.service.status(req.user,body); }
}
