import { Body, Controller, ForbiddenException, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from '../../common/auth.guard';
import { z } from 'zod';
import { validate } from '../../common/validation';
import { StudentsService } from './students.service';
import { StudentAccessService } from './student-access.service';

@UseGuards(AuthGuard)
@Controller()
export class StudentsController {
  constructor(private readonly studentsService: StudentsService, private readonly learningAccess: StudentAccessService) {}

  @Get('students/:studentId/learning-access')
  learningIdentity(@Req() req: AuthenticatedRequest, @Param('studentId') id: string) { return this.learningAccess.get(req.user, id); }
  @Post('students/:studentId/learning-access')
  updateLearningIdentity(@Req() req: AuthenticatedRequest, @Param('studentId') id: string, @Body() body: unknown) { return this.learningAccess.set(req.user, id, body); }
  @Post('students/:studentId/learning-access/codes')
  issueLearningCode(@Req() req: AuthenticatedRequest, @Param('studentId') id: string, @Body() body: unknown) { return this.learningAccess.issueCode(req.user, id, body); }
  @Post('students/:studentId/learning-access/sessions/:sessionId/revoke')
  revokeLearningSession(@Req() req: AuthenticatedRequest, @Param('studentId') id: string, @Param('sessionId') sessionId: string) { return this.learningAccess.revokeSession(req.user, id, sessionId); }

  @Post('students')
  createStudent(
    @Req() req: AuthenticatedRequest,
    @Body()
    body: {
      nickname: string;
      grade: number;
      preferredSessionMinutes: number;
      defaultVersionMap: {
        chinese: string;
        math: string;
        english: string;
      };
    },
  ) {
    return this.studentsService.createStudent(req.user, body);
  }

  @Get('students/:studentId/profile')
  getProfile(@Req() req: AuthenticatedRequest, @Param('studentId') studentId: string) {
    return this.studentsService.getProfile(req.user, studentId);
  }

  @Post('students/:studentId/settings')
  updateSettings(@Req() req: AuthenticatedRequest, @Param('studentId') studentId: string, @Body() body: unknown) {
    return this.studentsService.updateSettings(req.user, studentId, body);
  }

  @Post('parents/:parentId/bindings')
  bindStudent(
    @Req() req: AuthenticatedRequest,
    @Param('parentId') parentId: string,
    @Body() body: unknown,
  ) {
    if (req.user.id !== parentId && req.user.role !== 'admin') {
      throw new ForbiddenException('Cannot bind student for another parent');
    }

    const command = validate(z.object({ studentId: z.string().min(1).max(180), inviteToken: z.string().max(180).optional() }).strict(), body);
    return this.studentsService.bindStudent(req.user, command.studentId, command.inviteToken);
  }

  @Post('students/:studentId/invitations')
  createInvitation(@Req() req: AuthenticatedRequest, @Param('studentId') studentId: string,
    @Body() body: unknown) {
    if (!['parent', 'admin'].includes(req.user.role)) throw new ForbiddenException('需要家长权限');
    const command = validate(z.object({ recipientPrincipal: z.string() }).strict(), body);
    return this.studentsService.createInvitation(req.user, studentId, command.recipientPrincipal);
  }

  @Get('parents/:parentId/students')
  listChildren(@Req() req: AuthenticatedRequest, @Param('parentId') parentId: string) {
    if (req.user.id !== parentId && req.user.role !== 'admin') {
      throw new ForbiddenException('Cannot list another parent students');
    }

    return this.studentsService.listChildren(req.user);
  }

  @Get('students/:studentId/reviewers')
  reviewers(@Req() req: AuthenticatedRequest, @Param('studentId') studentId: string) {
    return this.studentsService.reviewerAssignments(req.user, studentId);
  }

  @Post('students/:studentId/reviewers')
  grantReviewer(@Req() req: AuthenticatedRequest, @Param('studentId') studentId: string, @Body() body: unknown) {
    return this.studentsService.grantReviewer(req.user, studentId, body);
  }

  @Post('students/:studentId/reviewers/:assignmentId/revoke')
  revokeReviewer(@Req() req: AuthenticatedRequest, @Param('studentId') studentId: string, @Param('assignmentId') assignmentId: string) {
    return this.studentsService.revokeReviewer(req.user, studentId, assignmentId);
  }
}
