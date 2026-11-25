const bcrypt = require("bcryptjs");
const prisma = require("../config/db");
const storageService = require("./storage.service");
const { isValidEmail, normalizeEmail } = require("../utils/validation.util");

const studentPreferencesCache = new Map();

const DEFAULT_STUDENT_PREFERENCES = {
  appearance: {
    theme: "light",
    accentColor: "blue",
    sidebarPreference: "expanded",
  },
  dateTime: {
    timezone: "Asia/Colombo (GMT+05:30)",
    timeFormat: "12-hour",
    dateFormat: "DD/MM/YYYY",
  },
  notifications: {
    assignments: {
      newAssignment: true,
      deadlineReminder: true,
      resultPublished: true,
    },
    exams: {
      upcomingExam: true,
      examReminder: true,
      resultAvailable: true,
    },
    courses: {
      newMaterial: true,
      announcements: true,
      liveSessionUpdates: true,
    },
    payments: {
      installmentReminder: true,
      paymentOverdue: true,
      paymentConfirmation: true,
    },
    channels: {
      inApp: true,
      email: true,
    },
  },
  learning: {
    defaultCourseView: "grid", // "grid" | "list"
    resumeBehavior: "resume_last", // "resume_last" | "start_beginning"
    autoplayNext: true,
    autoMarkComplete: true,
  },
  privacy: {
    profileVisibility: "course_members", // "private" | "course_members"
  },
};

/**
 * Get full profile of authenticated student
 */
async function getStudentProfile(userId) {
  const user = await prisma.user.findUnique({
    where: { userId },
    select: {
      userId: true,
      fullName: true,
      email: true,
      phone: true,
      role: true,
      profileImage: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      student: {
        select: {
          studentId: true,
          studentCode: true,
          dob: true,
          address: true,
          guardianName: true,
          guardianPhone: true,
          enrollments: {
            select: {
              enrollmentId: true,
              batchId: true,
              enrolledAt: true,
              accessStatus: true,
              status: true,
              batch: {
                select: {
                  batchId: true,
                  batchName: true,
                  course: {
                    select: {
                      courseId: true,
                      courseName: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  if (!user) {
    const error = new Error("Student account not found");
    error.statusCode = 404;
    throw error;
  }

  return user;
}

/**
 * Update authenticated student's personal details
 */
async function updateStudentProfile(userId, { fullName, phone, dob, address, guardianName, guardianPhone }) {
  const existingUser = await prisma.user.findUnique({
    where: { userId },
    include: { student: true },
  });

  if (!existingUser) {
    const error = new Error("Student account not found");
    error.statusCode = 404;
    throw error;
  }

  // Update user-level fields
  const userUpdateData = {};
  if (fullName !== undefined) {
    if (typeof fullName !== "string" || fullName.trim().length < 2) {
      const error = new Error("Full name must be at least 2 characters long");
      error.statusCode = 400;
      throw error;
    }
    userUpdateData.fullName = fullName.trim();
  }

  if (phone !== undefined) {
    userUpdateData.phone = phone ? phone.trim() : null;
  }

  // Update student-level fields
  const studentUpdateData = {};
  if (dob !== undefined) {
    studentUpdateData.dob = dob ? new Date(dob) : null;
  }
  if (address !== undefined) {
    studentUpdateData.address = address ? address.trim() : null;
  }
  if (guardianName !== undefined) {
    studentUpdateData.guardianName = guardianName ? guardianName.trim() : null;
  }
  if (guardianPhone !== undefined) {
    studentUpdateData.guardianPhone = guardianPhone ? guardianPhone.trim() : null;
  }

  // Execute database transaction
  const updatedUser = await prisma.$transaction(async (tx) => {
    if (Object.keys(userUpdateData).length > 0) {
      await tx.user.update({
        where: { userId },
        data: userUpdateData,
      });
    }

    if (existingUser.student && Object.keys(studentUpdateData).length > 0) {
      await tx.student.update({
        where: { userId },
        data: studentUpdateData,
      });
    }

    return await tx.user.findUnique({
      where: { userId },
      select: {
        userId: true,
        fullName: true,
        email: true,
        phone: true,
        role: true,
        profileImage: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        student: {
          select: {
            studentId: true,
            studentCode: true,
            dob: true,
            address: true,
            guardianName: true,
            guardianPhone: true,
          },
        },
      },
    });
  });

  return updatedUser;
}

/**
 * Upload student profile avatar
 */
async function uploadStudentAvatar(userId, file) {
  if (!file) {
    const error = new Error("No image file provided for upload");
    error.statusCode = 400;
    throw error;
  }

  const allowedMimeTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  if (!allowedMimeTypes.includes(file.mimetype)) {
    const error = new Error("Invalid file format. Allowed formats: JPG, PNG, WEBP, GIF");
    error.statusCode = 400;
    throw error;
  }

  const maxSize = 5 * 1024 * 1024;
  if (file.size > maxSize) {
    const error = new Error("File size exceeds 5MB limit");
    error.statusCode = 400;
    throw error;
  }

  const existingUser = await prisma.user.findUnique({ where: { userId } });
  if (!existingUser) {
    const error = new Error("Student account not found");
    error.statusCode = 404;
    throw error;
  }

  let fileUrl;
  try {
    const uploadRes = await storageService.uploadFile({
      buffer: file.buffer,
      originalname: file.originalname || "student-avatar.png",
      mimetype: file.mimetype,
      folder: "avatars",
    });
    fileUrl = uploadRes.fileUrl;
  } catch (storageErr) {
    console.warn("Storage upload fallback to Data URI for student avatar:", storageErr.message);
    const base64 = file.buffer.toString("base64");
    fileUrl = `data:${file.mimetype};base64,${base64}`;
  }

  const updatedUser = await prisma.user.update({
    where: { userId },
    data: { profileImage: fileUrl },
    select: {
      userId: true,
      fullName: true,
      email: true,
      profileImage: true,
    },
  });

  return {
    user: updatedUser,
    profileImage: fileUrl,
  };
}

/**
 * Remove student profile avatar
 */
async function removeStudentAvatar(userId) {
  const existingUser = await prisma.user.findUnique({ where: { userId } });
  if (!existingUser) {
    const error = new Error("Student account not found");
    error.statusCode = 404;
    throw error;
  }

  if (existingUser.profileImage) {
    const key = storageService.extractKeyFromUrl(existingUser.profileImage);
    if (key) {
      await storageService.deleteFile(key);
    }
  }

  const updatedUser = await prisma.user.update({
    where: { userId },
    data: { profileImage: null },
    select: {
      userId: true,
      fullName: true,
      email: true,
      profileImage: true,
    },
  });

  return {
    user: updatedUser,
    message: "Profile photo removed successfully",
  };
}

/**
 * Change student password with current password verification
 */
async function changeStudentPassword(userId, { currentPassword, newPassword }) {
  if (!currentPassword || !newPassword) {
    const error = new Error("Current password and new password are both required");
    error.statusCode = 400;
    throw error;
  }

  if (newPassword.length < 8) {
    const error = new Error("New password must be at least 8 characters long");
    error.statusCode = 400;
    throw error;
  }

  const user = await prisma.user.findUnique({ where: { userId } });
  if (!user) {
    const error = new Error("Student account not found");
    error.statusCode = 404;
    throw error;
  }

  const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!isMatch) {
    const error = new Error("Incorrect current password. Please try again.");
    error.statusCode = 400;
    throw error;
  }

  const isSame = await bcrypt.compare(newPassword, user.passwordHash);
  if (isSame) {
    const error = new Error("New password must be different from your current password");
    error.statusCode = 400;
    throw error;
  }

  const newPasswordHash = await bcrypt.hash(newPassword, 12);
  await prisma.user.update({
    where: { userId },
    data: { passwordHash: newPasswordHash },
  });

  return {
    message: "Password changed successfully. Your account is now secured with the new password.",
  };
}

/**
 * Change student email with password verification
 */
async function changeStudentEmail(userId, { newEmail, currentPassword }) {
  const normalizedEmail = normalizeEmail(newEmail);
  if (!isValidEmail(normalizedEmail)) {
    const error = new Error("A valid email address is required");
    error.statusCode = 400;
    throw error;
  }

  if (!currentPassword) {
    const error = new Error("Password confirmation is required to update email address");
    error.statusCode = 400;
    throw error;
  }

  const user = await prisma.user.findUnique({ where: { userId } });
  if (!user) {
    const error = new Error("Student account not found");
    error.statusCode = 404;
    throw error;
  }

  const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!isMatch) {
    const error = new Error("Incorrect password confirmation. Email update canceled.");
    error.statusCode = 400;
    throw error;
  }

  if (user.email.toLowerCase() === normalizedEmail) {
    const error = new Error("The new email is the same as your current email");
    error.statusCode = 400;
    throw error;
  }

  const existingWithEmail = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (existingWithEmail && existingWithEmail.userId !== userId) {
    const error = new Error("This email address is already registered to another user account");
    error.statusCode = 409;
    throw error;
  }

  const updatedUser = await prisma.user.update({
    where: { userId },
    data: { email: normalizedEmail },
    select: {
      userId: true,
      fullName: true,
      email: true,
    },
  });

  return {
    user: updatedUser,
    message: "Email address updated successfully.",
  };
}

/**
 * Get student session information
 */
async function getStudentSessionInfo(req, user) {
  const userAgent = req.headers["user-agent"] || "Unknown Browser / Client";
  const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "127.0.0.1";

  let device = "Desktop Device";
  if (/mobile/i.test(userAgent)) device = "Mobile Device";
  else if (/tablet|ipad/i.test(userAgent)) device = "Tablet Device";

  let browser = "Web Browser";
  if (/chrome|crios/i.test(userAgent) && !/edge|edg/i.test(userAgent)) browser = "Google Chrome";
  else if (/firefox|fxios/i.test(userAgent)) browser = "Mozilla Firefox";
  else if (/safari/i.test(userAgent) && !/chrome/i.test(userAgent)) browser = "Apple Safari";
  else if (/edg/i.test(userAgent)) browser = "Microsoft Edge";

  let os = "Operating System";
  if (/windows/i.test(userAgent)) os = "Windows";
  else if (/macintosh|mac os x/i.test(userAgent)) os = "macOS";
  else if (/linux/i.test(userAgent)) os = "Linux";
  else if (/android/i.test(userAgent)) os = "Android";
  else if (/iphone|ipad|ipod/i.test(userAgent)) os = "iOS";

  return {
    currentSession: {
      device,
      browser,
      os,
      ip: ip.replace("::ffff:", ""),
      lastActive: new Date().toISOString(),
      isCurrent: true,
      status: "Active",
    },
    sessions: [
      {
        id: "current",
        device: `${browser} on ${os}`,
        ip: ip.replace("::ffff:", ""),
        lastActive: "Just now",
        isCurrent: true,
        location: "Sri Lanka / Colombo",
      },
    ],
  };
}

/**
 * Helper to deep merge objects
 */
function deepMerge(target, source) {
  const output = { ...target };
  if (source && typeof source === "object" && !Array.isArray(source)) {
    Object.keys(source).forEach((key) => {
      if (
        source[key] &&
        typeof source[key] === "object" &&
        !Array.isArray(source[key]) &&
        target[key] &&
        typeof target[key] === "object" &&
        !Array.isArray(target[key])
      ) {
        output[key] = deepMerge(target[key], source[key]);
      } else {
        output[key] = source[key];
      }
    });
  }
  return output;
}

/**
 * Get student preferences (appearance, date/time, notifications, learning, privacy)
 */
async function getStudentPreferences(userId) {
  try {
    const record = await prisma.userPreference.findUnique({
      where: { userId },
    });

    if (record && record.preferences) {
      const merged = deepMerge(DEFAULT_STUDENT_PREFERENCES, record.preferences);
      studentPreferencesCache.set(userId, merged);
      return merged;
    }
  } catch (e) {
    console.warn("UserPreference table lookup failed, using fallback:", e.message);
  }

  if (studentPreferencesCache.has(userId)) {
    return studentPreferencesCache.get(userId);
  }

  return DEFAULT_STUDENT_PREFERENCES;
}

/**
 * Save student preferences
 */
async function saveStudentPreferences(userId, newPreferences) {
  const currentPreferences = await getStudentPreferences(userId);
  const merged = deepMerge(currentPreferences, newPreferences);

  try {
    const record = await prisma.userPreference.upsert({
      where: { userId },
      update: {
        preferences: merged,
        updatedAt: new Date(),
      },
      create: {
        userId,
        preferences: merged,
      },
    });

    studentPreferencesCache.set(userId, record.preferences);
    return record.preferences;
  } catch (e) {
    console.warn("UserPreference upsert failed, returning merged state:", e.message);
    studentPreferencesCache.set(userId, merged);
    return merged;
  }
}

/**
 * Export student data securely (sanitized profile, enrollments, progress)
 */
async function exportStudentData(userId) {
  const user = await prisma.user.findUnique({
    where: { userId },
    select: {
      userId: true,
      fullName: true,
      email: true,
      phone: true,
      status: true,
      createdAt: true,
      student: {
        select: {
          studentId: true,
          studentCode: true,
          dob: true,
          address: true,
          enrollments: {
            select: {
              enrollmentId: true,
              enrolledAt: true,
              accessStatus: true,
              status: true,
              batch: {
                select: {
                  batchName: true,
                  course: {
                    select: {
                      courseName: true,
                    },
                  },
                },
              },
            },
          },
          examAttempts: {
            select: {
              attemptId: true,
              startedAt: true,
              submittedAt: true,
              score: true,
              status: true,
              exam: {
                select: {
                  title: true,
                  totalMarks: true,
                },
              },
            },
          },
          progress: {
            select: {
              completionPct: true,
              status: true,
              lastAccessed: true,
              module: {
                select: {
                  moduleName: true,
                },
              },
            },
          },
        },
      },
    },
  });

  if (!user) {
    const error = new Error("Student account not found");
    error.statusCode = 404;
    throw error;
  }

  const preferences = await getStudentPreferences(userId);

  return {
    exportDate: new Date().toISOString(),
    account: {
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      studentCode: user.student?.studentCode,
      dob: user.student?.dob,
      address: user.student?.address,
      memberSince: user.createdAt,
    },
    enrolledCourses: (user.student?.enrollments || []).map((e) => ({
      courseName: e.batch?.course?.courseName,
      batchName: e.batch?.batchName,
      enrolledAt: e.enrolledAt,
      status: e.status,
    })),
    examAttempts: (user.student?.examAttempts || []).map((a) => ({
      examTitle: a.exam?.title,
      score: a.score,
      totalMarks: a.exam?.totalMarks,
      submittedAt: a.submittedAt,
      status: a.status,
    })),
    moduleProgress: (user.student?.progress || []).map((p) => ({
      moduleName: p.module?.moduleName,
      completionPercentage: p.completionPct,
      status: p.status,
      lastAccessed: p.lastAccessed,
    })),
    preferences,
  };
}

module.exports = {
  getStudentProfile,
  updateStudentProfile,
  uploadStudentAvatar,
  removeStudentAvatar,
  changeStudentPassword,
  changeStudentEmail,
  getStudentSessionInfo,
  getStudentPreferences,
  saveStudentPreferences,
  exportStudentData,
};
