import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { z } from 'zod';
import { validate } from '../../common/validation';
import { updateLearnerSettings } from './learner-settings';
import { hashToken } from '../auth/auth.service';
import { StudentProfile, SubjectEnrollment } from '@study-agent/contracts';
import { DomainEventBusService } from '../../infrastructure/domain-event-bus.service';
import {
  InMemoryStoreService,
  InMemoryUserAccount,
  ParentStudentBinding,
} from '../../infrastructure/in-memory-store.service';

type CreateStudentCommand = {
  nickname: string;
  grade: number;
  preferredSessionMinutes: number;
  defaultVersionMap: {
    chinese: string;
    math: string;
    english: string;
    chemistry?: string;
  };
};

@Injectable()
export class StudentsService {
  constructor(
    private readonly store: InMemoryStoreService,
    private readonly eventBus: DomainEventBusService,
  ) {}

  createStudent(parentUser: InMemoryUserAccount, command: CreateStudentCommand) {
    command = validate(z.object({ nickname: z.string().trim().min(1).max(50), grade: z.number().int().min(1).max(9),
      preferredSessionMinutes: z.number().int().min(5).max(90), defaultVersionMap: z.object({
        chinese: z.string().max(150), math: z.string().max(150), english: z.string().max(150), chemistry: z.string().max(150).optional(),
      }).strict() }).strict(), command);
    if (!['parent', 'admin'].includes(parentUser.role)) {
      throw new ForbiddenException('Only parent or admin can create student profile');
    }

    const profile: StudentProfile = {
      id: this.store.nextId('student'),
      userId: this.store.nextId('student_user'),
      nickname: command.nickname,
      grade: command.grade,
      preferredSessionMinutes: command.preferredSessionMinutes,
      defaultVersionMap: command.defaultVersionMap,
    };

    this.store.append('students', profile);

    const enrollments: SubjectEnrollment[] = (['chinese', 'math', 'english', ...(command.defaultVersionMap.chemistry ? ['chemistry' as const] : [])] as const).map((subject) => ({
      id: this.store.nextId('enroll'),
      studentId: profile.id,
      subject,
      enabled: Boolean(command.defaultVersionMap[subject]),
      textbookVersionId: command.defaultVersionMap[subject] ?? '',
    }));
    this.store.append('subjectEnrollments', ...enrollments);

    const binding: ParentStudentBinding = {
      id: this.store.nextId('binding'),
      parentUserId: parentUser.id,
      studentId: profile.id,
      relation: 'guardian',
      status: 'active',
    };
    this.store.append('bindings', binding);

    this.eventBus.publish('student.created', {
      studentId: profile.id,
      parentUserId: parentUser.id,
    });

    for (const enrollment of enrollments) {
      this.eventBus.publish('student.subject_enrolled', {
        studentId: profile.id,
        subject: enrollment.subject,
        textbookVersionId: enrollment.textbookVersionId,
      });
    }

    return {
      profile: {
        ...profile,
        enrollments,
      },
      enrollments,
      binding,
    };
  }

  createInvitation(parentUser: InMemoryUserAccount, studentId: string, recipientPrincipal: string) {
    this.assertCanAccessStudent(parentUser, studentId);
    if (!['parent', 'admin'].includes(parentUser.role)) throw new ForbiddenException();
    const principal = validate(z.string().trim().min(3).max(254), recipientPrincipal).toLowerCase();
    const token = randomBytes(32).toString('base64url');
    const invitation = { id: this.store.nextId('invite'), studentId, issuerId: parentUser.id,
      recipientPrincipal: principal, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(), consumedAt: null };
    this.store.append('studentInvitations', invitation);
    this.eventBus.publish('student.invitation_created', { studentId, issuerId: parentUser.id, invitationId: invitation.id });
    return { id: invitation.id, token, expiresAt: invitation.expiresAt, recipientPrincipal: principal };
  }

  bindStudent(parentUser: InMemoryUserAccount, studentId: string, inviteToken?: string) {
    if (parentUser.role !== 'parent') throw new ForbiddenException('需要家长账号接受邀请');
    const student = this.store.find('students', { id: studentId });
    if (!student) {
      throw new NotFoundException('Student not found');
    }

    const existing = this.store.find('bindings', { parentUserId: parentUser.id, studentId, status: 'active' });
    if (existing) {
      return existing;
    }

    const invitation = inviteToken ? this.store.find('studentInvitations', { studentId,
      tokenHash: hashToken(inviteToken), recipientPrincipal: parentUser.principal, consumedAt: null }) : undefined;
    const issuer = invitation && this.store.find('users', { id: invitation.issuerId, status: 'active', role: ['admin', 'parent'] });
    if (!invitation || !(Date.parse(invitation.expiresAt) > Date.now()) || !issuer ||
        (issuer.role !== 'admin' && !this.store.find('bindings', { studentId, parentUserId: issuer.id, status: 'active' }))) {
      throw new ForbiddenException('需要孩子监护人发给当前账号的有效邀请');
    }
    invitation.consumedAt = new Date().toISOString();

    const binding: ParentStudentBinding = {
      id: this.store.nextId('binding'),
      parentUserId: parentUser.id,
      studentId,
      relation: 'guardian',
      status: 'active',
    };
    this.store.append('bindings', binding);
    return binding;
  }

  updateSettings(requestUser: InMemoryUserAccount, studentId: string, input: unknown) {
    return updateLearnerSettings(this.store, requestUser, studentId, input, (user, id) => this.assertCanAccessStudent(user, id));
  }

  getProfile(requestUser: InMemoryUserAccount, studentId: string) {
    this.assertCanAccessStudent(requestUser, studentId);

    const profile = this.store.find('students', { id: studentId });
    if (!profile) {
      throw new NotFoundException('Student not found');
    }

    const enrollments = this.store.select('subjectEnrollments', { studentId: studentId });
    return {
      ...profile,
      enrollments,
    };
  }

  listChildren(parentUser: InMemoryUserAccount) {
    if (!['parent', 'admin'].includes(parentUser.role)) throw new ForbiddenException('需要监护人权限');
    const bindings = this.store.select('bindings', { parentUserId: parentUser.id, status: 'active' });
    return bindings.map((binding) => this.getProfile(parentUser, binding.studentId));
  }

  canReviewStudent(user: InMemoryUserAccount, studentId: string) {
    return user.role === 'admin' || (user.role === 'teacher' && Boolean(this.store.find('teacherAssignments', { studentId: studentId, teacherUserId: user.id, status: 'active' })));
  }

  assertCanReviewStudent(user: InMemoryUserAccount, studentId: string) {
    if (!this.canReviewStudent(user, studentId)) throw new ForbiddenException('需要监护人授予此孩子的评分复核权限');
  }

  assertGuardian(user: InMemoryUserAccount, studentId: string) {
    this.assertCanAccessStudent(user, studentId);
    if (!['parent', 'admin'].includes(user.role)) throw new ForbiddenException('需要监护人权限');
    if (!Boolean(this.store.find('students', { id: studentId }))) throw new NotFoundException('孩子档案不存在');
  }

  reviewerAssignments(user: InMemoryUserAccount, studentId: string) {
    this.assertGuardian(user, studentId);
    return this.store.select('teacherAssignments', { studentId: studentId }).map((assignment) => {
      const teacher = this.store.find('users', { id: assignment.teacherUserId });
      return { ...assignment, displayName: teacher?.displayName ?? '账号已不可用', principal: teacher?.principal ?? '' };
    });
  }

  grantReviewer(user: InMemoryUserAccount, studentId: string, input: unknown) {
    this.assertGuardian(user, studentId);
    const { principal } = validate(z.object({ principal: z.string().trim().min(3).max(254) }).strict(), input);
    const teacher = this.store.find('users', { principal: principal.toLowerCase(), role: 'teacher', status: 'active' });
    if (!teacher) throw new BadRequestException('请填写已开通教师身份的账号');
    const existing = this.store.find('teacherAssignments', { studentId: studentId, teacherUserId: teacher.id, status: 'active' });
    if (existing) return existing;
    const assignment = { id: this.store.nextId('teacher_assignment'), studentId, teacherUserId: teacher.id, grantedBy: user.id,
      permission: 'scoring_review' as const, status: 'active' as const, createdAt: new Date().toISOString(), revokedAt: null, revokedBy: null };
    this.store.append('teacherAssignments', assignment);
    this.eventBus.publish('student.reviewer_granted', { studentId, assignmentId: assignment.id, actorId: user.id });
    return assignment;
  }

  revokeReviewer(user: InMemoryUserAccount, studentId: string, assignmentId: string) {
    this.assertGuardian(user, studentId);
    const assignment = this.store.find('teacherAssignments', { id: assignmentId, studentId: studentId });
    if (!assignment) throw new NotFoundException('授权不存在');
    if (assignment.status === 'active') {
      assignment.status = 'revoked'; assignment.revokedAt = new Date().toISOString(); assignment.revokedBy = user.id;
      this.eventBus.publish('student.reviewer_revoked', { studentId, assignmentId, actorId: user.id });
    }
    return assignment;
  }

  assertCanAccessStudent(requestUser: InMemoryUserAccount, studentId: string) {
    if (requestUser.role === 'admin') {
      return;
    }
    if (requestUser.role === 'student') {
      if (Boolean(this.store.find('students', { id: studentId, userId: requestUser.id })) &&
        Boolean(this.store.find('studentLearningAccess', { studentId: studentId, userId: requestUser.id, status: 'enabled' }))) return;
      throw new ForbiddenException('只能访问当前孩子的学习记录');
    }

    const hasBinding = requestUser.role === 'parent' &&
      Boolean(this.store.find('bindings', { parentUserId: requestUser.id, studentId, status: 'active' }));
    if (!hasBinding) {
      throw new ForbiddenException('You cannot access this student');
    }
  }
}
